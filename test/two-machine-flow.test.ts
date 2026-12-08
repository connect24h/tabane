import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { collect } from '../src/app/collect.ts';
import type { AppContext } from '../src/app/context.ts';
import { loadDashboardInput } from '../src/app/dashboard-data.ts';
import { initMachine, type InitOptions } from '../src/app/init.ts';
import { loadConfig, parseConfig } from '../src/config/load.ts';
import type { Config } from '../src/config/schema.ts';
import { decrypt, formatIdentityFile, generateKeyPair, parseIdentityFile } from '../src/crypto/age.ts';
import type { DashboardInput } from '../src/dashboard/input.ts';
import { renderDashboard } from '../src/dashboard/render.ts';
import { CLAUDE_MODEL, claudeLine, codexLine, writeClaudeLog } from './flow-test-fixtures.ts';

const NOW = new Date('2026-12-03T12:00:00Z');
const TIME_ZONE = 'Asia/Tokyo';
const CODEX_MODEL = 'synthetic-codex-model';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-two-machine-flow-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function context(homeDir: string): AppContext {
  return {
    environment: {
      platform: process.platform,
      homeDir,
      variables: { XDG_CONFIG_HOME: join(homeDir, 'cfg'), XDG_STATE_HOME: join(homeDir, 'state') },
    },
    localTimeZone: TIME_ZONE,
    now: () => NOW,
    fetch: () => Promise.reject(new Error('Unexpected network request')),
    run: () => Promise.reject(new Error('Unexpected command')),
  };
}

async function setUp(options: InitOptions, ctx: AppContext) {
  const { configPath, machineKeyFile } = await initMachine(options, ctx);
  const config = await loadConfig(configPath, { ...ctx.environment, localTimeZone: ctx.localTimeZone });
  expect(config.encryption).toEqual({
    enabled: true,
    allowPlaintextMigration: false,
    recipients: [options.dashboardRecipient],
    identityFile: machineKeyFile,
  });
  expect((await readdir(dirname(configPath))).sort()).toEqual(['config.json', 'machine.key']);
  const identities = parseIdentityFile(await readFile(machineKeyFile, 'utf8'));
  expect(identities).toHaveLength(1);
  return { config, identities };
}

async function writeCodexLog(home: string): Promise<void> {
  const dir = join(home, '.codex', 'sessions');
  await mkdir(dir, { recursive: true });
  const lines = [
    JSON.stringify({ type: 'turn_context', payload: { model: CODEX_MODEL } }),
    codexLine('2026-12-02T11:00:00Z', 60, 7),
    codexLine('2026-12-03T02:00:00Z', 110, 19),
  ];
  await writeFile(join(dir, 'rollout-synthetic.jsonl'), `${lines.join('\n')}\n`);
}

async function collectMonth(config: Config, ctx: AppContext): Promise<Uint8Array> {
  expect(await collect(config, ctx)).toMatchObject({ failures: [], problems: [], changed: ['2026-12'] });
  const dir = join(config.storage.path, 'data', config.env);
  expect(await readdir(dir)).toEqual(['2026-12.json.age']);
  const file = join(dir, '2026-12.json.age');
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  const bytes = await readFile(file);
  expect(bytes.includes(CLAUDE_MODEL)).toBe(false);
  expect(bytes.includes(CODEX_MODEL)).toBe(false);
  return bytes;
}

function expectDashboardUsage(input: DashboardInput): void {
  expect(input.problems).toEqual([]);
  const months = [...input.months].sort((a, b) => a.env.localeCompare(b.env));
  expect(months).toMatchObject([
    {
      env: 'laptop',
      days: {
        '2026-12-02': { claude: { [CLAUDE_MODEL]: { input: 17, cachedInput: 100, cacheWrite: 0, output: 10 } } },
        '2026-12-03': { claude: { [CLAUDE_MODEL]: { input: 23, cachedInput: 100, cacheWrite: 0, output: 10 } } },
      },
    },
    {
      env: 'workstation',
      days: {
        '2026-12-02': { codex: { [CODEX_MODEL]: { input: 57, cachedInput: 3, cacheWrite: 0, output: 7 } } },
        '2026-12-03': { codex: { [CODEX_MODEL]: { input: 50, cachedInput: 0, cacheWrite: 0, output: 12 } } },
      },
    },
  ]);

  const html = renderDashboard(input).replace(/<script[\s\S]*?<\/script>/g, '');
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) ?? [];
  expect(rows.find((row) => row.includes('>laptop</span>'))).toContain('<b>260</b>');
  expect(rows.find((row) => row.includes('>workstation</span>'))).toContain('<b>129</b>');
  expect(html.match(/<div class="big">[^<]*<\/div>/g)).toContain('<div class="big">389</div>');
}

it('collects two machines into one encrypted folder for the dashboard while isolating machine keys', async () => {
  const laptopHome = join(root, 'laptop');
  const workstationHome = join(root, 'workstation');
  const storage = { type: 'folder', path: join(root, 'ledger') } as const;
  await mkdir(storage.path);
  const dashboardKey = await generateKeyPair();
  const dashboardKeyFile = join(root, 'dashboard.key');
  await writeFile(dashboardKeyFile, formatIdentityFile(dashboardKey, 'synthetic dashboard key'), { mode: 0o600 });
  const options = { storage, timeZone: TIME_ZONE, dashboardRecipient: dashboardKey.recipient };
  const laptopCtx = context(laptopHome);
  const workstationCtx = context(workstationHome);
  const laptop = await setUp({ ...options, env: 'laptop' }, laptopCtx);
  const workstation = await setUp({ ...options, env: 'workstation' }, workstationCtx);

  await writeClaudeLog(laptopHome, [
    claudeLine('m1', '2026-12-02T10:00:00Z', 17),
    claudeLine('m2', '2026-12-03T01:00:00Z', 23),
  ]);
  await writeCodexLog(workstationHome);
  const laptopMonth = await collectMonth(laptop.config, laptopCtx);
  const workstationMonth = await collectMonth(workstation.config, workstationCtx);

  const dashboardCtx = context(root);
  const dashboardConfig = parseConfig(
    { env: 'dashboard', storage, encryption: { enabled: false }, dashboard: { identityFile: dashboardKeyFile } },
    { ...dashboardCtx.environment, localTimeZone: dashboardCtx.localTimeZone },
  );
  expectDashboardUsage(await loadDashboardInput(dashboardConfig, dashboardCtx));

  await expect(decrypt(laptopMonth, laptop.identities)).resolves.toContain(CLAUDE_MODEL);
  await expect(decrypt(workstationMonth, workstation.identities)).resolves.toContain(CODEX_MODEL);
  await expect(decrypt(workstationMonth, laptop.identities)).rejects.toMatchObject({ code: 'KEY_MISSING' });
  await expect(decrypt(laptopMonth, workstation.identities)).rejects.toMatchObject({ code: 'KEY_MISSING' });
});
