import * as fs from 'node:fs';
import type * as fsPromises from 'node:fs/promises';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../config/load.ts';
import { ledgerMonthSchema, type LedgerMonth } from '../core/ledger/schema.ts';
import { ZERO_TOKENS } from '../core/usage.ts';
import { writeMonths } from '../storage/month-files.ts';
import { collect } from './collect.ts';
import type { AppContext } from './context.ts';
import { readSources } from './read-sources.ts';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});
vi.mock('node:fs/promises', { spy: true });
vi.mock('node:timers/promises', { spy: true });
vi.mock('./read-sources.ts', { spy: true });

const now = new Date('2026-12-03T12:00:00Z');
const existing: LedgerMonth = {
  version: 1,
  env: 'lab',
  month: '2026-12',
  updatedAt: '2026-12-02T20:00:00.000Z',
  days: {},
  limits: {},
};
const disabledSources = {
  claude: { enabled: false },
  codex: { enabled: false },
  agy: { enabled: false },
  grok: { enabled: false },
};
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-heartbeat-'));
});
afterEach(async () => {
  vi.mocked(fs.createReadStream).mockReset();
  vi.mocked(readdir).mockReset();
  vi.mocked(lstat).mockReset();
  vi.mocked(readSources).mockReset();
  vi.mocked(sleep).mockReset();
  await rm(root, { recursive: true, force: true });
});

function runCollect(
  overrides: Record<string, unknown> = {},
  { collectorVersion, write = true }: { collectorVersion?: string; write?: boolean } = {},
) {
  const environment = {
    platform: process.platform,
    homeDir: root,
    variables: { TABANE_STATE_DIR: join(root, 'state') },
  };
  const config = parseConfig(
    {
      env: existing.env,
      encryption: { enabled: false },
      storage: { type: 'folder', path: root },
      ...overrides,
    },
    { ...environment, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment,
    localTimeZone: 'UTC',
    ...(collectorVersion === undefined ? {} : { collectorVersion }),
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  return collect(config, ctx, { write });
}

function storeMonth(month: LedgerMonth) {
  return writeMonths(root, month.env, { months: { [month.month]: month }, changed: [month.month], recipients: null });
}

function readCurrentMonth() {
  return readFile(join(root, 'data', existing.env, '2026-12.json'), 'utf-8');
}

async function writeClaudeLog(timestamps: readonly string[]) {
  const log = join(root, '.claude', 'projects', 'synthetic');
  await mkdir(log, { recursive: true });
  await writeFile(
    join(log, 'session.jsonl'),
    timestamps
      .map((timestamp, i) =>
        JSON.stringify({
          type: 'assistant',
          timestamp,
          message: { id: `m${i}`, role: 'assistant', model: 'synthetic-model', usage: { input_tokens: 1 } },
        }),
      )
      .join('\n'),
  );
}

function deferred() {
  let signal: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { promise, resolve: () => signal?.() };
}

it.each([
  ['folder', 'folder'],
  ['rclone', 'rclone'],
  ['rclone', 'folder'],
])('preserves usage and quotas when %s and %s collections overlap', async (firstBackend, secondBackend) => {
  await storeMonth(existing);
  const readingFirst = deferred();
  const releaseFirst = deferred();
  const secondWaiting = deferred();
  const firstDay = '2026-12-02';
  const secondDay = '2026-12-03';
  vi.mocked(readSources).mockImplementation(async (_sources, { now }) => {
    const first = now.toISOString().startsWith(firstDay);
    if (first) {
      readingFirst.resolve();
      await releaseFirst.promise;
    }
    const count = first ? 2 : 3;
    return [
      {
        id: 'claude',
        ok: true,
        reading: {
          events: [{ at: now, model: 'synthetic-model', tokens: { ...ZERO_TOKENS, input: count }, costUsd: null }],
          limits: {
            observedAt: now.toISOString(),
            windows: [{ name: '7d', account: 'synthetic', usedPercent: count, resetsAt: null }],
            notes: [],
          },
        },
      },
    ];
  });
  vi.mocked(sleep).mockImplementationOnce(() => {
    secondWaiting.resolve();
    return Promise.resolve();
  });

  const start = (type: string, day: string, publish: boolean) => {
    const environment = { platform: process.platform, homeDir: root, variables: {} };
    const config = parseConfig(
      {
        env: existing.env,
        encryption: { enabled: false },
        storage: { type, path: root, ...(type === 'rclone' ? { remote: 'synthetic:' } : {}) },
        sources: disabledSources,
      },
      { ...environment, localTimeZone: 'UTC' },
    );
    return collect(
      config,
      {
        environment,
        localTimeZone: 'UTC',
        now: () => new Date(`${day}T12:00:00Z`),
        fetch: () => Promise.reject(new Error('Unexpected network access')),
        run: () => Promise.resolve({ stdout: '' }),
      },
      { publish },
    );
  };
  const first = start(firstBackend, firstDay, true);
  await Promise.race([readingFirst.promise, first]);
  const second = start(secondBackend, secondDay, secondBackend === 'rclone');
  try {
    // Without a lock, the second collection finishes before the first can write its stale result.
    await Promise.race([secondWaiting.promise, second]);
  } finally {
    releaseFirst.resolve();
    await Promise.all([first, second]);
  }

  const month = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  expect(month.days[firstDay]?.claude?.['synthetic-model']?.input).toBe(2);
  expect(month.days[secondDay]?.claude?.['synthetic-model']?.input).toBe(3);
  expect(month.limits[firstDay]?.claude).toMatchObject([{ usedPercent: 2 }]);
  expect(month.limits[secondDay]?.claude).toMatchObject([{ usedPercent: 3 }]);
});

describe('collect heartbeat', () => {
  it('preserves the stored collection timestamp when every enabled source fails', async () => {
    await storeMonth(existing);
    const before = await readCurrentMonth();

    const result = await runCollect({
      sources: { ...disabledSources, openrouter: { enabled: true, keyEnv: 'SYNTHETIC_KEY' } },
    });

    expect(result.failures).toEqual([expect.objectContaining({ id: 'openrouter' })]);
    expect(result.changed).toEqual([]);
    expect(result.written).toEqual([]);
    expect(await readCurrentMonth()).toBe(before);
  });

  it('skips an idle heartbeat when the only configured source cannot load', async () => {
    const result = await runCollect({
      sources: disabledSources,
      customSources: [join(root, 'missing-source.json')],
    });

    expect(result.problems).toHaveLength(1);
    expect(result.written).toEqual([]);
    await expect(readCurrentMonth()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes an idle heartbeat with zero enabled sources', async () => {
    const result = await runCollect({ sources: disabledSources });

    expect(result.written).toHaveLength(1);
    expect(result.months['2026-12']?.lastCollectedAt).toBe(now.toISOString());
  });

  it('stores the build version on current-month writes without triggering an idle write', async () => {
    const month = { ...existing, env: 'env-a', lastCollectedAt: '2026-12-03T11:00:00Z' };
    const older = { ...month, month: '2026-11' };
    await storeMonth(month);
    await storeMonth(older);
    const version = '0.7.0+abcdef0';
    const idle = await runCollect({ env: 'env-a', sources: disabledSources }, { collectorVersion: version });
    expect(idle.written).toEqual([]);
    expect(idle.months['2026-12']).not.toHaveProperty('collectorVersion');

    await writeClaudeLog(['2026-11-30T11:00:00Z', '2026-12-03T10:00:00Z']);
    const collected = await runCollect({ env: 'env-a' }, { collectorVersion: version });
    expect(collected.changed).toEqual(['2026-11', '2026-12']);
    expect(collected.months['2026-11']).not.toHaveProperty('collectorVersion');
    expect(JSON.parse(await readFile(join(root, 'data', 'env-a', '2026-12.json'), 'utf-8'))).toMatchObject({
      collectorVersion: version,
    });
  });

  it('stamps a changed current month even when its heartbeat is fresh, leaving backfilled months unstamped', async () => {
    await storeMonth({ ...existing, lastCollectedAt: '2026-12-03T11:00:00Z' });
    await writeClaudeLog(['2026-11-30T11:00:00Z', '2026-12-03T10:00:00Z']);

    const result = await runCollect();

    expect(result.changed).toEqual(['2026-11', '2026-12']);
    expect(result.months['2026-11']).not.toHaveProperty('lastCollectedAt');
    expect(JSON.parse(await readCurrentMonth())).toMatchObject({
      lastCollectedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
  });

  it.each([
    ['a 13-hour-old heartbeat', { lastCollectedAt: '2026-12-02T23:00:00Z', updatedAt: now.toISOString() }],
    ['an old legacy update', {}],
    ['a future legacy update', { updatedAt: '2026-12-15T12:00:00Z' }],
  ])('writes the current heartbeat without usage changes given %s', async (_label, overrides) => {
    const month = { ...existing, ...overrides };
    await storeMonth(month);

    const result = await runCollect();

    expect(result.changed).toEqual(['2026-12']);
    expect(result.written).toHaveLength(1);
    expect(JSON.parse(await readCurrentMonth())).toEqual({ ...month, lastCollectedAt: now.toISOString() });
  });

  it('repairs a future heartbeat on the first idle collect after a clock rollback, but skips preview', async () => {
    const month = { ...existing, lastCollectedAt: '2026-12-15T12:00:00Z' };
    await storeMonth(month);
    const before = await readCurrentMonth();
    const config = { sources: disabledSources, collect: { heartbeatHours: 0 } };

    const preview = await runCollect(config, { write: false });
    expect(preview.changed).toEqual([]);
    expect(preview.written).toEqual([]);
    expect(await readCurrentMonth()).toBe(before);

    const result = await runCollect(config);
    expect(result.changed).toEqual(['2026-12']);
    expect(result.written).toHaveLength(1);
    expect(JSON.parse(await readCurrentMonth())).toEqual({ ...month, lastCollectedAt: now.toISOString() });
  });

  it.each([
    { lastCollectedAt: '2026-12-03T11:00:00Z' },
    { updatedAt: '2026-12-03T11:00:00Z' },
    { lastCollectedAt: '2026-12-03T00:00:00Z' },
  ])('skips idle writes when the collection timestamp is at most 12 hours old (%j)', async (overrides) => {
    await storeMonth({ ...existing, ...overrides });
    const before = await readCurrentMonth();

    const result = await runCollect();

    expect(result.changed).toEqual([]);
    expect(result.written).toEqual([]);
    expect(await readCurrentMonth()).toBe(before);
  });

  describe('with collect.heartbeatHours below the 3-hour collection age', () => {
    const month = { ...existing, lastCollectedAt: '2026-12-03T09:00:00.000Z' };

    it.each([2, 0])('refreshes the timestamp after a successful idle collect (%d h)', async (heartbeatHours) => {
      await storeMonth(month);

      const result = await runCollect({ collect: { heartbeatHours } });

      expect(result.failures).toEqual([]);
      expect(result.changed).toEqual(['2026-12']);
      expect(result.written).toHaveLength(1);
      expect(JSON.parse(await readCurrentMonth())).toEqual({ ...month, lastCollectedAt: now.toISOString() });
    });

    it('keeps the stored timestamp while the interval has not elapsed', async () => {
      await storeMonth(month);
      const before = await readCurrentMonth();

      const result = await runCollect({ collect: { heartbeatHours: 3 } });

      expect(result.written).toEqual([]);
      expect(await readCurrentMonth()).toBe(before);
    });

    it('keeps the stored timestamp when every enabled source fails', async () => {
      await storeMonth(month);
      const before = await readCurrentMonth();

      const result = await runCollect({
        collect: { heartbeatHours: 0 },
        sources: { ...disabledSources, openrouter: { enabled: true, keyEnv: 'SYNTHETIC_KEY' } },
      });

      expect(result.failures).toEqual([expect.objectContaining({ id: 'openrouter' })]);
      expect(result.changed).toEqual([]);
      expect(result.written).toEqual([]);
      expect(await readCurrentMonth()).toBe(before);
    });
  });

  it('creates an empty current month for an idle machine with no ledger', async () => {
    const result = await runCollect();

    expect(result.written).toHaveLength(1);
    expect(JSON.parse(await readCurrentMonth())).toMatchObject({
      env: existing.env,
      month: existing.month,
      lastCollectedAt: now.toISOString(),
      days: {},
      limits: {},
    });
  });

  it('still backfills retained logs after an initial heartbeat-only collect', async () => {
    await runCollect();
    await writeClaudeLog(['2026-11-01T10:00:00Z']);

    const result = await runCollect();

    expect(result.changed).toEqual(['2026-11']);
    expect(result.months['2026-11']?.days['2026-11-01']?.claude?.['synthetic-model']?.input).toBe(1);
  });

  it('backfills after a limits-only collect and resumes the 14-day recount once usage is stored', async () => {
    const snapshot = join(root, 'claude-status.json');
    await writeFile(
      snapshot,
      JSON.stringify({
        observedAt: now.toISOString(),
        rate_limits: { seven_day: { used_percentage: 23, resets_at: '2026-12-08T00:00:00Z' } },
      }),
    );
    const first = await runCollect({ sources: { ...disabledSources, claude: { snapshot } } });
    expect(first.months['2026-12']?.days).toEqual({});
    expect(first.months['2026-12']?.limits['2026-12-03']?.claude).toMatchObject([{ usedPercent: 23 }]);

    await writeClaudeLog(['2026-11-03T12:00:00Z']);
    const second = await runCollect();
    expect(second.months['2026-11']?.days['2026-11-03']?.claude?.['synthetic-model']?.input).toBe(1);
    expect(second.months['2026-12']?.limits).toEqual(first.months['2026-12']?.limits);

    await runCollect();
    expect(vi.mocked(readSources).mock.lastCall?.[1].since).toEqual(new Date('2026-11-20T00:00:00Z'));
  });
});

it.each([
  {
    label: 'an existing state file',
    previousState: JSON.stringify({ version: 1, lastTotalUsd: 10, days: { '2026-12-02': 2 } }),
    expectedCost: 2.5,
  },
  { label: 'no state file', previousState: undefined, expectedCost: 1 },
])('previews OpenRouter credits with $label without writing state', async ({ previousState, expectedCost }) => {
  const stateDir = join(root, 'state');
  const stateFile = join(stateDir, 'openrouter-credits.json');
  if (previousState !== undefined) {
    await mkdir(stateDir);
    await writeFile(stateFile, previousState, { mode: 0o600 });
  }
  const environment = {
    platform: process.platform,
    homeDir: root,
    variables: { TABANE_STATE_DIR: stateDir, SYNTHETIC_KEY: 'synthetic' },
  };
  const config = parseConfig(
    {
      env: existing.env,
      encryption: { enabled: false },
      storage: { type: 'folder', path: root },
      sources: { ...disabledSources, openrouter: { enabled: true, mode: 'credits', keyEnv: 'SYNTHETIC_KEY' } },
    },
    { ...environment, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment,
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.resolve(Response.json({ data: { usage: 12.5, usage_daily: 1 } })),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };

  const result = await collect(config, ctx, { write: false });

  expect(result.failures).toEqual([]);
  expect(result.months['2026-12']?.days['2026-12-03']?.openrouter?.spend?.costUsd).toBe(expectedCost);
  if (previousState === undefined) {
    await expect(readFile(stateFile, 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    expect(await readFile(stateFile, 'utf-8')).toBe(previousState);
  }
});

it.each([
  { command: 'collect', write: true },
  { command: 'preview', write: false },
])('uses the ledger time zone for OpenRouter credits across a month boundary in $command', async ({ write }) => {
  const decemberDay = '2026-12-31';
  const januaryDay = '2027-01-01';
  await storeMonth({
    ...existing,
    timeZone: 'Asia/Tokyo',
    updatedAt: '2026-12-31T14:00:00.000Z',
    days: {
      [decemberDay]: {
        openrouter: { spend: { input: 0, output: 0, cachedInput: 0, cacheWrite: 0, events: 1, costUsd: 5 } },
      },
    },
  });
  const stateDir = join(root, 'state');
  const stateFile = join(stateDir, 'openrouter-credits.json');
  const previousState = { version: 1, lastTotalUsd: 10, days: { [decemberDay]: 5 } };
  await mkdir(stateDir);
  await writeFile(stateFile, JSON.stringify(previousState), { mode: 0o600 });
  const environment = {
    platform: process.platform,
    homeDir: root,
    variables: { TABANE_STATE_DIR: stateDir, SYNTHETIC_KEY: 'synthetic' },
  };
  const config = parseConfig(
    {
      env: existing.env,
      timeZone: 'America/Los_Angeles',
      encryption: { enabled: false },
      storage: { type: 'folder', path: root },
      sources: { ...disabledSources, openrouter: { enabled: true, mode: 'credits', keyEnv: 'SYNTHETIC_KEY' } },
    },
    { ...environment, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment,
    localTimeZone: 'UTC',
    now: () => new Date('2026-12-31T16:00:00Z'),
    fetch: () => Promise.resolve(Response.json({ data: { usage: 12 } })),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };

  const result = await collect(config, ctx, { write, publish: false });

  expect(result.failures).toEqual([]);
  expect(result.months['2026-12']?.days[decemberDay]?.openrouter?.spend?.costUsd).toBe(5);
  expect(result.months['2027-01']?.days[januaryDay]?.openrouter?.spend?.costUsd).toBe(2);
  expect(JSON.parse(await readFile(stateFile, 'utf-8'))).toEqual(
    write ? { version: 1, lastTotalUsd: 12, days: { [decemberDay]: 5, [januaryDay]: 2 } } : previousState,
  );
});

it('saves other sources and keeps recorded history when one plugin exceeds the daily model limit', async () => {
  const day = '2026-12-03';
  const at = `${day}T10:00:00Z`;
  // Plugins inside the storage folder are refused, so they live beside it.
  const pluginDir = await mkdtemp(join(tmpdir(), 'tabane-collect-plugin-'));
  const writePlugin = async (name: string, models: number, limits = '') => {
    const file = join(pluginDir, name);
    const code = `export default { id: 'many-models', read: () => ({
      events: Array.from({ length: ${models} }, (_, i) => ({ at: '${at}', model: 'm-' + i, tokens: { input: 7 } })),
      ${limits}
    }) };`;
    await writeFile(file, code, { mode: 0o600 });
    return file;
  };
  try {
    await writeClaudeLog([at]);
    await runCollect({ plugins: [await writePlugin('within-limit.mjs', 1)] });
    const before = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
    expect(before.days[day]?.claude?.['synthetic-model']?.input).toBe(1);
    expect(before.days[day]?.['many-models']?.['m-0']?.input).toBe(7);

    await writeClaudeLog([at, at, at]);
    const limits = `limits: { observedAt: '${at}', windows: [{ name: 'daily', usedPercent: 40 }] },`;
    const result = await runCollect({ plugins: [await writePlugin('over-limit.mjs', 501, limits)] });

    expect(result.failures.map(({ id }) => id)).toEqual(['many-models']);
    expect(result.failures[0]?.error).toContain('too many models');
    expect(result.written).toHaveLength(1);
    const after = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
    expect(after.days[day]?.claude?.['synthetic-model']?.input).toBe(3);
    expect(after.days[day]?.['many-models']).toEqual(before.days[day]?.['many-models']);
    expect(after.limits[day]?.['many-models']).toBeUndefined();
    expect(result.problems).toEqual([]);
  } finally {
    await rm(pluginDir, { recursive: true, force: true });
  }
});

it.each([
  ['readdir', 'EACCES'],
  ['directory lstat', 'EACCES'],
  ['file lstat', 'EIO'],
  ['file lstat', 'ENOENT'],
])('handles %s reporting %s during a partial Claude recount', async (operation, code) => {
  const timestamp = '2026-12-03T10:00:00Z';
  const day = '2026-12-03';
  await writeClaudeLog([timestamp]);
  await runCollect();
  const before = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  expect(before.days[day]?.claude?.['synthetic-model']?.input).toBe(1);

  const projects = join(root, '.claude', 'projects');
  const hidden = join(projects, 'hidden');
  await rename(join(projects, 'synthetic'), hidden);
  // Even the readable subset exceeds the previous total, so mergeDay would accept it.
  await writeClaudeLog([timestamp, timestamp]);
  const codex = join(root, '.codex', 'sessions');
  await mkdir(codex, { recursive: true });
  await writeFile(
    join(codex, 'rollout-synthetic.jsonl'),
    JSON.stringify({ timestamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 8 } } } }),
  );
  const actual = await vi.importActual<typeof fsPromises>('node:fs/promises');
  const error = Object.assign(new Error('synthetic discovery error'), { code });
  if (operation === 'readdir') {
    vi.mocked(readdir).mockImplementation((path, options) =>
      path === hidden ? Promise.reject(error) : actual.readdir(path, options),
    );
  } else {
    const target = operation === 'directory lstat' ? hidden : join(hidden, 'session.jsonl');
    vi.mocked(lstat).mockImplementation((path, options) =>
      path === target ? Promise.reject(error) : actual.lstat(path, options),
    );
  }

  const result = await runCollect();
  const after = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  expect(after.days[day]?.codex?.codex?.input).toBe(8);
  if (code === 'ENOENT') {
    expect(result.failures).toEqual([]);
    expect(after.days[day]?.claude?.['synthetic-model']?.input).toBe(2);
  } else {
    expect(result.failures).toEqual([{ id: 'claude', error: error.message }]);
    expect(after.days[day]?.claude).toEqual(before.days[day]?.claude);
  }
});

it.each(['EIO', 'ENOENT'])('preserves Claude usage and recounts Codex when a Claude log reports %s', async (code) => {
  const timestamp = '2026-12-03T10:00:00Z';
  await writeClaudeLog([timestamp, timestamp]);
  const codex = join(root, '.codex', 'sessions');
  await mkdir(codex, { recursive: true });
  const writeRollout = (input_tokens: number) =>
    writeFile(
      join(codex, 'rollout-synthetic.jsonl'),
      JSON.stringify({ timestamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens } } } }),
    );
  await writeRollout(4);
  await runCollect();
  const before = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  const day = '2026-12-03';
  expect(before.days[day]?.claude?.['synthetic-model']?.input).toBe(2);

  const log = join(root, '.claude', 'projects', 'synthetic', 'session.jsonl');
  const firstLineBytes = (await readFile(log)).indexOf(10) + 1;
  const { createReadStream } = await vi.importActual<typeof fs>('node:fs');
  const injectedError = Object.assign(new Error('synthetic log read error'), { code });
  let reads = 0;
  vi.mocked(fs.createReadStream).mockImplementation((path, options) => {
    if (path !== log) return createReadStream(path, options);
    if (code === 'ENOENT') return createReadStream(join(root, 'rotated.jsonl'), options);
    return createReadStream(path, {
      ...(typeof options === 'string' ? { encoding: options } : options),
      highWaterMark: firstLineBytes,
      fs: {
        open: fs.open,
        close: fs.close,
        read: (
          fd: number,
          buffer: Buffer,
          offset: number,
          length: number,
          position: number | undefined,
          callback: (error: NodeJS.ErrnoException | null, bytesRead: number, buffer: Buffer) => void,
        ) => {
          if (reads++ === 0) fs.read(fd, buffer, offset, length, position ?? null, callback);
          else callback(injectedError, 0, buffer);
        },
      },
    });
  });
  await writeRollout(8);

  const result = await runCollect();

  const after = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  expect(after.days[day]?.claude).toEqual(before.days[day]?.claude);
  expect(after.days[day]?.codex?.codex?.input).toBe(8);
  expect(result.failures).toEqual(code === 'EIO' ? [{ id: 'claude', error: injectedError.message }] : []);
});

it('adds new Codex usage on a day whose earlier session was archived after it was collected', async () => {
  const day = '2026-12-03';
  const sessions = join(root, '.codex', 'sessions');
  const archive = join(root, '.codex', 'archived_sessions');
  await Promise.all([sessions, archive].map((dir) => mkdir(dir, { recursive: true })));
  const writeRollout = (name: string, input_tokens: number) =>
    writeFile(
      join(sessions, name),
      JSON.stringify({
        timestamp: `${day}T10:00:00Z`,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens } } },
      }),
    );
  await writeRollout('rollout-first.jsonl', 8);
  await runCollect();

  await rename(join(sessions, 'rollout-first.jsonl'), join(archive, 'rollout-first.jsonl'));
  await writeRollout('rollout-second.jsonl', 3);
  await runCollect();

  const month = ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth()));
  expect(month.days[day]?.codex?.codex?.input).toBe(11);
});

it('counts agy steps after the last recorded agy day even when Claude updated the month later', async () => {
  const oldDay = '2026-12-01';
  const legacy = { agy: { agy: { input: 24, output: 18, cachedInput: 10, cacheWrite: 0, events: 2, costUsd: null } } };
  const claude = {
    claude: { 'synthetic-model': { input: 1, output: 0, cachedInput: 0, cacheWrite: 0, events: 1, costUsd: null } },
  };
  await storeMonth({ ...existing, days: { [oldDay]: legacy, '2026-12-02': claude } });
  const directory = join(root, '.gemini', 'antigravity-cli', 'conversations');
  await mkdir(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'synthetic.db'));
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER, data BLOB); CREATE TABLE steps(idx INTEGER, metadata BLOB)');
    // UTC step timestamps for Dec 1 23:00, Dec 2 08:00 and Dec 3 08:00, respectively.
    for (const [idx, seconds] of [
      [240, 162, 189],
      [128, 160, 191],
      [128, 195, 196],
    ].entries()) {
      db.prepare('INSERT INTO steps VALUES (?, ?)').run(idx, new Uint8Array([10, 6, 8, ...seconds, 216, 6]));
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(
        idx,
        new Uint8Array([10, 8, 34, 6, 16, 12, 24, 9, 40, 5]),
      );
    }
  } finally {
    db.close();
  }
  const first = await runCollect();
  const step = { agy: { agy: { input: 12, output: 9, cachedInput: 5, cacheWrite: 0, events: 1, costUsd: null } } };
  expect(first.months['2026-12']?.days).toEqual({
    [oldDay]: legacy,
    '2026-12-02': { ...claude, ...step },
    '2026-12-03': step,
  });
  expect(first.months['2026-12']?.agyStepDaysFrom).toBe('2026-12-02');
  const second = await runCollect();
  expect(second.months['2026-12']?.days).toEqual(first.months['2026-12']?.days);
  expect(second.changed).toEqual([]);
});

it('writes configured account aliases for unlabelled quotas while preserving reported names', async () => {
  const snapshot = join(root, 'claude-status.json');
  const reading = {
    observedAt: '2026-12-03T11:00:00Z',
    rate_limits: { seven_day: { used_percentage: 23, resets_at: '2026-12-08T00:00:00Z' } },
  };
  await writeFile(
    snapshot,
    JSON.stringify({ accounts: { 'cycle:legacy': reading, 'acct:secondary': { ...reading, account: 'secondary' } } }),
  );

  await runCollect({
    accountAliases: { lab: { claude: 'primary' }, 'other-machine': { claude: 'unrelated' } },
    sources: { claude: { snapshot }, codex: false, agy: false, grok: false },
  });

  expect(ledgerMonthSchema.parse(JSON.parse(await readCurrentMonth())).limits['2026-12-03']?.claude).toEqual([
    expect.objectContaining({ account: 'primary', usedPercent: 23 }),
    expect.objectContaining({ account: 'secondary', usedPercent: 23 }),
  ]);
});

it('collects named Claude and Codex profiles from configured and default paths into version 1', async () => {
  const dedicated = join(root, 'claude-profile.json');
  const codex = join(root, 'codex-profile');
  const defaultCodex = join(root, '.codex', 'sessions');
  const state = join(root, 'state');
  const snapshot = (observedAt: string, used_percentage: number) => ({
    observedAt,
    rate_limits: { seven_day: { used_percentage, resets_at: '2026-12-08T00:00:00Z' } },
  });
  const rollout = (timestamp: string, used_percent: number) =>
    JSON.stringify({
      timestamp,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 4 } },
        rate_limits: { secondary: { used_percent, window_minutes: 10080 } },
      },
    });
  await Promise.all([state, codex, defaultCodex].map((dir) => mkdir(dir, { recursive: true })));
  await Promise.all([
    writeFile(dedicated, JSON.stringify(snapshot('2026-12-02T11:00:00Z', 21))),
    writeFile(
      join(state, 'claude-status.json'),
      JSON.stringify({
        accounts: {
          'acct:beta': { ...snapshot('2026-12-03T11:00:00Z', 35), account: 'beta' },
          'acct:other': { ...snapshot('2026-12-03T11:00:00Z', 99), account: 'other' },
        },
      }),
    ),
    writeFile(join(codex, 'rollout-one.jsonl'), rollout('2026-12-03T11:00:00Z', 55)),
    writeFile(join(defaultCodex, 'rollout-two.jsonl'), rollout('2026-12-03T11:30:00Z', 70)),
    writeClaudeLog(['2026-12-03T11:00:00Z']),
  ]);
  await runCollect({
    sources: {
      claude: { accounts: [{ name: 'alpha', snapshot: dedicated }, { name: 'beta' }] },
      codex: { accounts: [{ name: 'alpha', dir: codex }, { name: 'beta' }] },
      agy: false,
      grok: false,
    },
  });
  expect(JSON.parse(await readCurrentMonth())).toMatchObject({
    version: 1,
    days: {
      '2026-12-03': {
        claude: { 'synthetic-model': { input: 1, events: 1 } },
        codex: { codex: { input: 8, events: 2 } },
      },
    },
    limits: {
      '2026-12-02': { claude: [{ account: 'alpha', usedPercent: 21, observedAt: '2026-12-02T11:00:00.000Z' }] },
      '2026-12-03': {
        claude: [{ account: 'beta', usedPercent: 35, observedAt: '2026-12-03T11:00:00.000Z' }],
        codex: [
          { account: 'alpha', usedPercent: 55, observedAt: '2026-12-03T11:00:00.000Z' },
          { account: 'beta', usedPercent: 70, observedAt: '2026-12-03T11:30:00.000Z' },
        ],
      },
    },
  });
});

describe.each(['UTC', 'America/Los_Angeles'])('declarative times without an offset, process in %s', (processZone) => {
  beforeEach(() => {
    vi.stubEnv('TZ', processZone);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['the configured zone', undefined],
    ['the recorded zone when the configured one differs', 'Asia/Tokyo'],
  ])('are filed under their written day in %s', async (_name, recorded) => {
    const storage = join(root, 'ledger');
    await mkdir(storage);
    if (recorded !== undefined) {
      const month = { ...existing, timeZone: recorded };
      await writeMonths(storage, month.env, { months: { '2026-12': month }, changed: ['2026-12'], recipients: null });
    }
    const definition = join(root, 'definition.json');
    await writeFile(
      definition,
      JSON.stringify({
        id: 'sample-tool',
        path: join(root, 'usage.csv'),
        format: 'csv',
        fields: { time: 'time', input: 'input' },
      }),
    );
    await writeFile(
      join(root, 'usage.csv'),
      'time,input\n2026-12-02T00:00:00,1\n2026-12-02 23:59:59,2\n2026-12-03T00:00:00,4\n',
    );
    const result = await runCollect(
      {
        storage: { type: 'folder', path: storage },
        sources: disabledSources,
        customSources: [definition],
        timeZone: recorded === undefined ? 'Asia/Tokyo' : 'America/Los_Angeles',
      },
      { write: false },
    );
    expect(result.failures).toEqual([]);
    const days = result.months['2026-12']?.days ?? {};
    const inputs = Object.entries(days).map(([day, sources]) => [
      day,
      Object.values(sources['sample-tool'] ?? {}).reduce((sum, usage) => sum + usage.input, 0),
    ]);
    expect(Object.fromEntries(inputs)).toEqual({ '2026-12-02': 3, '2026-12-03': 4 });
  });
});
