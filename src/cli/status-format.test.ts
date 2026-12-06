import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import type { CliIO } from './io.ts';
import { formatReset, statusCommand } from './commands/status.ts';

describe('formatReset', () => {
  const now = new Date('2026-12-03T05:00:00Z'); // 14:00 in Tokyo

  it('shows only the time for a reset later today', () => {
    expect(formatReset('2026-12-03T10:00:00Z', now, 'Asia/Tokyo')).toBe('19:00');
  });

  it('adds the date for a reset on another day', () => {
    expect(formatReset('2026-12-09T17:00:00Z', now, 'Asia/Tokyo')).toBe('10 Dec, 02:00');
  });

  it('says unknown without a reset time', () => {
    expect(formatReset(null, now, 'Asia/Tokyo')).toBe('unknown');
  });
});

it('prints account labels and inferred account numbers while preserving per-window times in JSON', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-status-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const entry = (used_percentage: number, observedAt: string, account?: string) => ({
    observedAt,
    account,
    rate_limits: { seven_day: { used_percentage, resets_at: '2026-12-08T00:00:00Z' } },
  });
  await Promise.all([
    writeFile(
      join(root, 'config.json'),
      JSON.stringify({
        env: 'synthetic-env',
        storage: { type: 'folder', path: root },
        encryption: { enabled: false },
        sources: { agy: false, grok: false, codex: false },
      }),
    ),
    writeFile(
      join(root, 'claude-status.json'),
      JSON.stringify({
        accounts: {
          'acct:alpha': entry(95, '2026-12-03T10:00:00Z', 'alpha'),
          'cycle:one': entry(60, '2026-12-03T10:30:00Z'),
          'cycle:two': entry(12, '2026-12-03T11:00:00Z'),
        },
      }),
    ),
  ]);
  let stdout = '';
  let stderr = '';
  const io: CliIO = {
    context: {
      environment: {
        platform: process.platform,
        homeDir: root,
        variables: { TABANE_CONFIG_DIR: root, TABANE_STATE_DIR: root },
      },
      now: () => new Date('2026-12-03T12:00:00Z'),
      localTimeZone: 'UTC',
      fetch: () => Promise.reject(new Error('Unexpected network request')),
      run: () => Promise.reject(new Error('Unexpected command')),
    },
    stdin: Readable.from([]),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
  };
  expect(await statusCommand([], io)).toBe(2);
  expect(stdout).toContain('claude 7d [alpha]  95%  warning');
  expect(stdout).toContain('claude 7d account 1/3  12%');
  expect(stdout).toContain('claude 7d account 2/3  60%');
  expect(stderr).toBe('');
  stdout = '';
  expect(await statusCommand(['--json'], io)).toBe(2);
  const status = z.looseObject({ windows: z.array(z.looseObject({})) }).parse(JSON.parse(stdout));
  expect(status).toMatchObject({
    windows: [
      { observedAt: '2026-12-03T11:00:00.000Z', usedPercent: 12 },
      { observedAt: '2026-12-03T10:30:00.000Z', usedPercent: 60 },
      { observedAt: '2026-12-03T10:00:00.000Z', usedPercent: 95, accountLabel: 'alpha', observingEnv: 'synthetic-env' },
    ],
    failures: [],
    warning: true,
  });
  expect(status.windows[0]).not.toHaveProperty('accountLabel');
});
