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
