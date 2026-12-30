import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { RESET_TOLERANCE_MS } from '../core/limit-cycles.ts';
import { parseAgyStatusInput } from '../sources/agy/quota.ts';
import { claudeStatusFileSchema } from '../sources/claude/status.ts';
import type { AppContext } from './context.ts';
import {
  agySnapshotPath,
  agyStatusText,
  claudeSnapshotPath,
  claudeStatusText,
  saveAgyStatus,
  saveClaudeStatus,
} from './hook.ts';

it('prints the same normalized limits the Claude parser stores', () => {
  expect(
    claudeStatusText(
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 120 }, seven_day: { used_percentage: -1 } } }),
    ),
  ).toBe('5h 100%');
  expect(
    claudeStatusText(
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 35.6 }, seven_day: { used_percentage: 0 } } }),
    ),
  ).toBe('5h 36% · 7d 0%');
  expect(claudeStatusText('{invalid')).toBe('');
  expect(claudeStatusText('{}')).toBe('');
});

it('prints normalized Antigravity limits from statusline and usage payloads', () => {
  expect(
    agyStatusText(
      JSON.stringify({
        quota: {
          'gemini-5h': { remaining_fraction: 0.899585, reset_time: '2026-12-05T05:35:15Z' },
          'gemini-weekly': { remaining_fraction: 0.843762, reset_time: '2026-12-08T05:58:47Z' },
        },
      }),
    ),
  ).toBe('5h 10% · 7d 16%');
  expect(
    agyStatusText(
      JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.75, reset_time: '2026-12-08T05:58:47Z' }],
              },
            ],
          },
        },
      }),
    ),
  ).toBe('7d 25%');
  expect(agyStatusText('{invalid')).toBe('');
  expect(agyStatusText('{}')).toBe('');
});

async function snapshotFixture(snapshotPath = claudeSnapshotPath) {
  const root = await mkdtemp(join(tmpdir(), 'tabane-snapshot-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  let now = new Date('2026-12-03T12:00:00Z');
  const ctx: AppContext = {
    environment: { platform: process.platform, homeDir: root, variables: { TABANE_STATE_DIR: root } },
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network request')),
    run: () => Promise.reject(new Error('Unexpected command')),
  };
  const path = snapshotPath(ctx);
  return {
    ctx,
    path,
    advance: () => {
      now = new Date(now.getTime() + 60_000);
    },
    read: () => readFile(path, 'utf8'),
  };
}

function agyBucket(remaining_fraction: number, reset_time: string) {
  return { remaining_fraction, reset_time: new Date(reset_time).toISOString() };
}

it('saves an early Antigravity reset and rejects the old weekly cycle without rewriting the file', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const oldQuota = { 'gemini-weekly': agyBucket(0.418, '2026-12-08T00:00:00Z') };
  const newQuota = { 'gemini-weekly': agyBucket(0.943, '2026-12-12T00:00:00Z') };
  expect(await saveAgyStatus(JSON.stringify({ quota: oldQuota }), fixture.ctx)).toBe(true);
  fixture.advance();
  expect(await saveAgyStatus(JSON.stringify({ quota: newQuota }), fixture.ctx)).toBe(true);
  const saved = await fixture.read();
  expect(JSON.parse(saved)).toEqual({ observedAt: fixture.ctx.now().toISOString(), quota: newQuota });

  fixture.advance();
  expect(await saveAgyStatus(JSON.stringify({ quota: oldQuota }), fixture.ctx)).toBe(false);
  expect(await fixture.read()).toBe(saved);
});

it('preserves an omitted live bucket with its original observation time', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const active = agyBucket(0.9, '2026-12-03T12:03:00Z');
  const observedAt = fixture.ctx.now().toISOString();
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': active } }), fixture.ctx);
  fixture.advance();
  const weekly = agyBucket(0.9, '2026-12-12T00:00:00Z');
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': weekly } }), fixture.ctx);
  expect(JSON.parse(await fixture.read())).toMatchObject({ quota: { 'gemini-5h': { ...active, observedAt } } });
  fixture.advance();
  fixture.advance();
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': weekly } }), fixture.ctx);
  expect(JSON.parse(await fixture.read())).toEqual({
    observedAt: fixture.ctx.now().toISOString(),
    quota: { 'gemini-weekly': weekly },
  });
});

it('keeps active omitted Antigravity buckets across partial updates without resurrecting expired ones', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const firstAt = fixture.ctx.now().toISOString();
  const fiveHour = agyBucket(0.9, '2026-12-03T12:01:30Z');
  const weekly = agyBucket(0.8, '2026-12-12T00:00:00Z');
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': fiveHour, 'gemini-weekly': weekly } }), fixture.ctx);

  fixture.advance();
  const secondAt = fixture.ctx.now().toISOString();
  const laterWeekly = { ...weekly, remaining_fraction: 0.5 };
  expect(await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': laterWeekly } }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({
    observedAt: secondAt,
    quota: { 'gemini-5h': { ...fiveHour, observedAt: firstAt }, 'gemini-weekly': laterWeekly },
  });

  fixture.advance();
  const thirdAt = fixture.ctx.now().toISOString();
  expect(await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': laterWeekly } }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({ observedAt: thirdAt, quota: { 'gemini-weekly': laterWeekly } });

  fixture.advance();
  const nextFiveHour = agyBucket(0.95, '2026-12-03T17:00:00Z');
  expect(await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': nextFiveHour } }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({
    observedAt: fixture.ctx.now().toISOString(),
    quota: { 'gemini-5h': nextFiveHour, 'gemini-weekly': { ...laterWeekly, observedAt: thirdAt } },
  });
});

it('keeps an omitted Antigravity bucket that has no reset time', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const firstAt = fixture.ctx.now().toISOString();
  const fiveHour = { remaining_fraction: 0.9, reset_time: null };
  const weekly = agyBucket(0.8, '2026-12-12T00:00:00Z');
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': fiveHour, 'gemini-weekly': weekly } }), fixture.ctx);

  fixture.advance();
  const laterWeekly = { ...weekly, remaining_fraction: 0.5 };
  expect(await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': laterWeekly } }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({
    observedAt: fixture.ctx.now().toISOString(),
    quota: { 'gemini-5h': { ...fiveHour, observedAt: firstAt }, 'gemini-weekly': laterWeekly },
  });
});

it('keeps an omitted active bucket for one named Antigravity account without touching another', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const alphaAt = fixture.ctx.now().toISOString();
  const alphaFiveHour = agyBucket(0.9, '2026-12-03T16:00:00Z');
  const alphaWeekly = agyBucket(0.8, '2026-12-10T00:00:00Z');
  const alphaQuota = { 'gemini-5h': alphaFiveHour, 'gemini-weekly': alphaWeekly };
  await saveAgyStatus(JSON.stringify({ quota: alphaQuota }), fixture.ctx, { account: 'alpha' });

  fixture.advance();
  const betaAt = fixture.ctx.now().toISOString();
  const betaQuota = { 'gemini-weekly': agyBucket(0.95, '2026-12-12T00:00:00Z') };
  await saveAgyStatus(JSON.stringify({ quota: betaQuota }), fixture.ctx, { account: 'beta' });

  fixture.advance();
  const laterWeekly = { ...alphaWeekly, remaining_fraction: 0.5 };
  expect(
    await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': laterWeekly } }), fixture.ctx, { account: 'alpha' }),
  ).toBe(true);
  const alpha = {
    observedAt: fixture.ctx.now().toISOString(),
    account: 'alpha',
    quota: { 'gemini-5h': { ...alphaFiveHour, observedAt: alphaAt }, 'gemini-weekly': laterWeekly },
  };
  expect(JSON.parse(await fixture.read())).toEqual({
    ...alpha,
    accounts: { 'acct:alpha': alpha, 'acct:beta': { observedAt: betaAt, account: 'beta', quota: betaQuota } },
  });
});

it('keeps the active Antigravity 5h bucket when an expired 5h reading arrives with new weekly usage', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const active = agyBucket(0.9, '2026-12-03T12:03:00Z');
  const originalTime = fixture.ctx.now().toISOString();
  const weekly = agyBucket(0.943, '2026-12-12T00:00:00Z');
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': active, 'gemini-weekly': weekly } }), fixture.ctx);

  fixture.advance();
  const updatedWeekly = { ...weekly, remaining_fraction: 0.9 };
  const expired = agyBucket(0.4, fixture.ctx.now().toISOString());
  const quota = { 'gemini-5h': expired, 'gemini-weekly': updatedWeekly };
  expect(await saveAgyStatus(JSON.stringify({ quota }), fixture.ctx)).toBe(true);
  const saved = await fixture.read();
  expect(JSON.parse(saved)).toEqual({
    observedAt: fixture.ctx.now().toISOString(),
    quota: { 'gemini-5h': { ...active, observedAt: originalTime }, 'gemini-weekly': updatedWeekly },
  });

  expect(await saveAgyStatus(JSON.stringify({ quota: { 'gemini-5h': expired } }), fixture.ctx)).toBe(false);
  expect(await fixture.read()).toBe(saved);
});

it('updates Antigravity usage when the reset moves backward within the same cycle', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const previous = agyBucket(0.943, '2026-12-12T00:00:00Z');
  await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': previous } }), fixture.ctx);

  fixture.advance();
  const reset = new Date(Date.parse(previous.reset_time) - RESET_TOLERANCE_MS).toISOString();
  const quota = { 'gemini-weekly': agyBucket(0.9, reset) };
  expect(await saveAgyStatus(JSON.stringify({ quota }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({ observedAt: fixture.ctx.now().toISOString(), quota });
});

it('stores multiple named Antigravity accounts independently and prevents per-account cycle regression', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const alphaQuota = { 'gemini-weekly': agyBucket(0.8, '2026-12-10T00:00:00Z') };
  const betaQuota = { 'gemini-weekly': agyBucket(0.95, '2026-12-12T00:00:00Z') };
  expect(await saveAgyStatus(JSON.stringify({ quota: alphaQuota }), fixture.ctx, { account: 'alpha' })).toBe(true);
  fixture.advance();
  expect(await saveAgyStatus(JSON.stringify({ quota: betaQuota }), fixture.ctx, { account: 'beta' })).toBe(true);
  expect(JSON.parse(await fixture.read())).toEqual({
    observedAt: '2026-12-03T12:01:00.000Z',
    account: 'beta',
    quota: betaQuota,
    accounts: {
      'acct:beta': { observedAt: '2026-12-03T12:01:00.000Z', account: 'beta', quota: betaQuota },
      'acct:alpha': { observedAt: '2026-12-03T12:00:00.000Z', account: 'alpha', quota: alphaQuota },
    },
  });
  fixture.advance();
  const olderBeta = { 'gemini-weekly': agyBucket(0.5, '2026-12-09T00:00:00Z') };
  expect(await saveAgyStatus(JSON.stringify({ quota: olderBeta }), fixture.ctx, { account: 'beta' })).toBe(false);
});

it('rejects placeholder 0% now+7d fallback resets and recovers if one was already stored', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const liveQuota = {
    'gemini-5h': agyBucket(0.9, '2026-12-03T16:00:00Z'),
    'gemini-weekly': agyBucket(0.585, '2026-12-07T22:08:19Z'),
  };
  expect(await saveAgyStatus(JSON.stringify({ quota: liveQuota }), fixture.ctx, { account: 'alpha' })).toBe(true);
  const before = await fixture.read();

  fixture.advance();
  const placeholderReset = new Date(fixture.ctx.now().getTime() + 7 * 24 * 60 * 60 * 1000 - 1000).toISOString();
  const placeholderQuota = {
    'gemini-5h': { remaining_fraction: 1, reset_time: null },
    'gemini-weekly': { remaining_fraction: 1, reset_time: placeholderReset },
  };
  expect(await saveAgyStatus(JSON.stringify({ quota: placeholderQuota }), fixture.ctx, { account: 'alpha' })).toBe(
    false,
  );
  expect(await fixture.read()).toBe(before);

  const recovery = await snapshotFixture(agySnapshotPath);
  const bogusReset = new Date(recovery.ctx.now().getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  expect(
    await saveAgyStatus(
      JSON.stringify({ quota: { 'gemini-weekly': { remaining_fraction: 1, reset_time: bogusReset } } }),
      recovery.ctx,
      { account: 'alpha' },
    ),
  ).toBe(true);
  recovery.advance();
  const realWeekly = agyBucket(0.11, '2026-12-07T22:08:19Z');
  expect(
    await saveAgyStatus(JSON.stringify({ quota: { 'gemini-weekly': realWeekly } }), recovery.ctx, { account: 'alpha' }),
  ).toBe(true);
  expect(JSON.parse(await recovery.read())).toMatchObject({
    quota: { 'gemini-weekly': realWeekly },
    accounts: { 'acct:alpha': { quota: { 'gemini-weekly': realWeekly } } },
  });
});

it('round-trips Gemini and third-party quota without relabelling either group', async () => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const thirdParty = {
    '3p-5h': agyBucket(0.02, '2026-12-03T15:00:00Z'),
    '3p-weekly': agyBucket(0.5, '2026-12-09T00:00:00Z'),
  };
  expect(await saveAgyStatus(JSON.stringify({ quota: thirdParty }), fixture.ctx)).toBe(true);
  const firstAt = fixture.ctx.now().toISOString();
  expect(JSON.parse(await fixture.read())).toEqual({ observedAt: firstAt, quota: thirdParty });

  fixture.advance();
  const gemini = {
    'gemini-5h': agyBucket(0.9, '2026-12-03T16:00:00Z'),
    'gemini-weekly': agyBucket(0.8, '2026-12-10T00:00:00Z'),
  };
  expect(await saveAgyStatus(JSON.stringify({ quota: gemini }), fixture.ctx)).toBe(true);
  const saved: unknown = JSON.parse(await fixture.read());
  expect(saved).toEqual({
    observedAt: fixture.ctx.now().toISOString(),
    quota: {
      ...gemini,
      '3p-5h': { ...thirdParty['3p-5h'], observedAt: firstAt },
      '3p-weekly': { ...thirdParty['3p-weekly'], observedAt: firstAt },
    },
  });
  expect(parseAgyStatusInput(saved).windows.map(({ name, usedPercent }) => [name, usedPercent])).toEqual([
    ['5h', 10],
    ['7d', 20],
    ['3p-5h', 98],
    ['3p-7d', 50],
  ]);
});

it.each([
  ['gemini', '3p'],
  ['3p', 'gemini'],
])('checks %s placeholder resets and old cycles independently of %s', async (rejected, accepted) => {
  const fixture = await snapshotFixture(agySnapshotPath);
  const live = Object.fromEntries(
    [rejected, accepted].flatMap((group) => [
      [`${group}-5h`, agyBucket(0.9, '2026-12-03T16:00:00Z')],
      [`${group}-weekly`, agyBucket(0.4, '2026-12-07T00:00:00Z')],
    ]),
  );
  await saveAgyStatus(JSON.stringify({ quota: live }), fixture.ctx);
  const observedAt = fixture.ctx.now().toISOString();
  const retained = {
    [`${rejected}-5h`]: { ...live[`${rejected}-5h`], observedAt },
    [`${rejected}-weekly`]: { ...live[`${rejected}-weekly`], observedAt },
  };

  // A 0% weekly reading is a placeholder only when its own group's 5h bucket has no reset time.
  fixture.advance();
  const weeklyReset = agyBucket(1, '2026-12-09T00:00:00Z');
  const next = {
    [`${accepted}-5h`]: agyBucket(0.85, '2026-12-03T16:00:00Z'),
    [`${accepted}-weekly`]: weeklyReset,
  };
  const placeholder = {
    [`${rejected}-5h`]: { remaining_fraction: 1, reset_time: null },
    [`${rejected}-weekly`]: weeklyReset,
  };
  expect(await saveAgyStatus(JSON.stringify({ quota: { ...placeholder, ...next } }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toMatchObject({ quota: { ...retained, ...next } });

  fixture.advance();
  const oldCycle = agyBucket(0.3, '2026-12-05T00:00:00Z');
  const current = agyBucket(0.95, '2026-12-09T00:00:00Z');
  const quota = { [`${rejected}-weekly`]: oldCycle, [`${accepted}-weekly`]: current };
  expect(await saveAgyStatus(JSON.stringify({ quota }), fixture.ctx)).toBe(true);
  expect(JSON.parse(await fixture.read())).toMatchObject({
    quota: { [`${rejected}-weekly`]: retained[`${rejected}-weekly`], [`${accepted}-weekly`]: current },
  });
});

function input(used: number, reset = '2026-12-07T00:02:00Z') {
  return JSON.stringify({
    email: 'private email field',
    organization_id: 'private organization field',
    session_id: 'private session field',
    workspace: { current_dir: 'private path field' },
    account: 'ignored-input',
    rate_limits: {
      seven_day: { used_percentage: used, resets_at: reset },
      five_hour: { used_percentage: used + 1, resets_at: '2026-12-03T15:00:00Z' },
    },
  });
}

it('serializes concurrent named hooks with private file permissions and a legacy top-level snapshot', async () => {
  const fixture = await snapshotFixture();
  await Promise.all(['alpha', 'beta'].map((account) => saveClaudeStatus(input(60), fixture.ctx, { account })));
  fixture.advance();
  await saveClaudeStatus(input(23), fixture.ctx, { account: 'beta' });
  const text = await fixture.read();
  expect(JSON.parse(text)).toMatchObject({
    observedAt: '2026-12-03T12:01:00.000Z',
    account: 'beta',
    rate_limits: { seven_day: { used_percentage: 23 } },
    accounts: {
      'acct:alpha': {
        account: 'alpha',
        observedAt: '2026-12-03T12:00:00.000Z',
        rate_limits: { seven_day: { used_percentage: 60 } },
      },
      'acct:beta': {
        account: 'beta',
        observedAt: '2026-12-03T12:01:00.000Z',
        rate_limits: { seven_day: { used_percentage: 23 } },
      },
    },
  });
  expect(text).not.toMatch(/private|session_id|organization_id|ignored-input/);
  if (process.platform !== 'win32') expect((await stat(fixture.path)).mode & 0o777).toBe(0o600);
  expect(await saveClaudeStatus('{}', fixture.ctx)).toBe(false);
  expect(await fixture.read()).toBe(text);
});

it.each([{ account: 'alpha' }, {}])('keeps an active Claude window that a later payload omits: %j', async (options) => {
  const fixture = await snapshotFixture();
  const firstAt = fixture.ctx.now().toISOString();
  const fiveHour = { used_percentage: 40, resets_at: '2026-12-03T12:01:30.000Z' };
  const weekly = { used_percentage: 60, resets_at: '2026-12-07T00:00:00.000Z' };
  const save = (rate_limits: object) => saveClaudeStatus(JSON.stringify({ rate_limits }), fixture.ctx, options);
  await save({ five_hour: fiveHour, seven_day: weekly });

  fixture.advance();
  const laterWeekly = { ...weekly, used_percentage: 61 };
  await save({ seven_day: laterWeekly });
  const kept = {
    observedAt: fixture.ctx.now().toISOString(),
    ...options,
    rate_limits: { five_hour: { ...fiveHour, observedAt: firstAt }, seven_day: laterWeekly },
  };
  const saved = z.looseObject({ accounts: z.record(z.string(), z.unknown()) }).parse(JSON.parse(await fixture.read()));
  expect(saved).toMatchObject(kept);
  expect(Object.values(saved.accounts)).toEqual([kept]);

  // The omitted window stays only while it is active.
  fixture.advance();
  await save({ seven_day: laterWeekly });
  expect(await fixture.read()).not.toContain('five_hour');
});

it('keeps an omitted Claude weekly window for its own account only', async () => {
  const fixture = await snapshotFixture();
  const firstAt = fixture.ctx.now().toISOString();
  await saveClaudeStatus(input(60), fixture.ctx, { account: 'alpha' });
  const rate_limits = { five_hour: { used_percentage: 5, resets_at: '2026-12-03T17:00:00.000Z' } };
  for (const account of ['beta', 'alpha']) {
    fixture.advance();
    await saveClaudeStatus(JSON.stringify({ rate_limits }), fixture.ctx, { account });
  }
  expect(JSON.parse(await fixture.read())).toMatchObject({
    accounts: {
      'acct:alpha': { rate_limits: { ...rate_limits, seven_day: { used_percentage: 60, observedAt: firstAt } } },
    },
  });
  expect(JSON.parse(await fixture.read())).not.toHaveProperty('accounts.acct:beta.rate_limits.seven_day');
});

it('splits usage drops within a reset bucket and picks the compatible slot on the next reading', async () => {
  const fixture = await snapshotFixture();
  const bucket = Math.floor(Date.parse('2026-12-07T00:02:00Z') / 600_000);
  const base = `cycle:seven_day:${bucket}`;
  for (const [used, reset] of [
    [64, '2026-12-07T00:02:00Z'],
    [59, '2026-12-07T00:03:00Z'],
    [10, '2026-12-07T00:09:00Z'],
    [18, '2026-12-07T00:01:00Z'],
    [72, '2026-12-07T00:04:00Z'],
    [8, '2026-12-07T00:04:00Z'],
  ] as const) {
    await saveClaudeStatus(input(used, reset), fixture.ctx);
    fixture.advance();
  }
  expect(JSON.parse(await fixture.read())).toMatchObject({
    accounts: {
      [base]: { rate_limits: { seven_day: { used_percentage: 72 } } },
      [`${base}#2`]: { rate_limits: { seven_day: { used_percentage: 18 } } },
      [`${base}#3`]: { rate_limits: { seven_day: { used_percentage: 8 } } },
    },
  });
});

it('migrates legacy snapshots, prunes fully expired entries, and keeps the newest 20', async () => {
  const fixture = await snapshotFixture();
  const rate_limits = { five_hour: { used_percentage: 32, resets_at: '2026-12-03T15:00:00.000Z' } };
  await writeFile(fixture.path, JSON.stringify({ observedAt: '2026-12-03T11:55:00Z', rate_limits }));
  await saveClaudeStatus(input(20), fixture.ctx, { account: 'alpha' });
  expect(JSON.parse(await fixture.read())).toMatchObject({
    accounts: {
      [`cycle:five_hour:${Math.floor(Date.parse(rate_limits.five_hour.resets_at) / 600_000)}`]: { rate_limits },
      'acct:alpha': { account: 'alpha' },
    },
  });
  const entries = Array.from({ length: 20 }, (_, i): readonly [string, object] => {
    const account = `profile-${i}`;
    return [
      `acct:${account}`,
      { account, rate_limits, observedAt: new Date(Date.parse('2026-12-03T11:00:00Z') + i * 60_000).toISOString() },
    ];
  });
  entries.push([
    'acct:expired',
    {
      account: 'expired',
      observedAt: '2026-12-03T11:59:00Z',
      rate_limits: { five_hour: { used_percentage: 40, resets_at: '2026-12-02T11:59:00Z' } },
    },
  ]);
  await writeFile(fixture.path, JSON.stringify({ accounts: Object.fromEntries(entries) }));
  await saveClaudeStatus(input(20), fixture.ctx, { account: 'alpha' });
  const text = await fixture.read();
  expect(JSON.parse(text)).toMatchObject({
    accounts: { 'acct:alpha': { account: 'alpha' }, 'acct:profile-19': { account: 'profile-19' } },
  });
  expect(Object.keys(claudeStatusFileSchema.parse(JSON.parse(text)).accounts ?? {})).toHaveLength(20);
  expect(text).not.toMatch(/acct:profile-0|acct:expired/);
});

it('recovers the snapshot lock after an interrupted hook and skips invalid snapshots', async () => {
  const { ctx, path, read } = await snapshotFixture();
  const lock = `${path}.lock`;
  await mkdir(lock);
  await utimes(lock, new Date(0), new Date(0));
  await writeFile(path, '{invalid previous snapshot');
  expect(await saveClaudeStatus(input(63), ctx, { account: 'alpha' })).toBe(true);
  expect(JSON.parse(await read())).toMatchObject({ accounts: { 'acct:alpha': { account: 'alpha' } } });
  await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
});
