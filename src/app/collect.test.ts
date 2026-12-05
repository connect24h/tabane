import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../config/load.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { writeMonths } from '../storage/month-files.ts';
import { collect } from './collect.ts';
import type { AppContext } from './context.ts';

const now = new Date('2026-12-03T12:00:00Z');
const existing: LedgerMonth = {
  version: 1,
  env: 'lab',
  month: '2026-12',
  updatedAt: '2026-12-02T20:00:00.000Z',
  days: {},
  limits: {},
};
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-heartbeat-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function runCollect(overrides: Record<string, unknown> = {}) {
  const environment = { platform: process.platform, homeDir: root, variables: {} };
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
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  return collect(config, ctx);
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

describe('collect heartbeat', () => {
  const disabledSources = {
    claude: { enabled: false },
    codex: { enabled: false },
    agy: { enabled: false },
    grok: { enabled: false },
  };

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
  ])('writes the current heartbeat without usage changes given %s', async (_label, overrides) => {
    const month = { ...existing, ...overrides };
    await storeMonth(month);

    const result = await runCollect();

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
});
