import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../app/context.ts';
import { main } from './main.ts';

let home: string;
let stateHome: string;
let now: number;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'tabane-hook-'));
  stateHome = join(home, 'state');
  now = Date.parse('2026-12-03T12:00:00Z');
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function invoke(args: readonly string[], stdin = '', variables: AppContext['environment']['variables'] = {}) {
  let stdout = '';
  let stderr = '';
  const code = await main(['hook', ...args], {
    context: {
      environment: {
        platform: process.platform,
        homeDir: home,
        variables: { XDG_STATE_HOME: stateHome, LOCALAPPDATA: stateHome, ...variables },
      },
      localTimeZone: 'UTC',
      now: () => new Date(now),
      fetch: () => Promise.reject(new Error('Unexpected network request')),
      run: () => Promise.reject(new Error('Unexpected command')),
    },
    stdin: Readable.from([stdin]),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
  });
  return { code, stdout, stderr };
}

const model = { display_name: 'Test Model' };
const contextWindow = {
  context_window_size: 200_000,
  used_percentage: 40,
  total_input_tokens: 120_000,
  total_output_tokens: 2_000,
  current_usage: {
    input_tokens: 10_000,
    cache_creation_input_tokens: 20_000,
    cache_read_input_tokens: 50_000,
    output_tokens: 2_000,
  },
};
const claudeStatus = {
  model,
  session_id: 'synthetic-session-id',
  cwd: '/home/user/synthetic',
  context_window: contextWindow,
  cost: { total_cost_usd: 1.25, total_lines_added: 12, total_lines_removed: 3 },
  rate_limits: {
    five_hour: { used_percentage: 80, resets_at: '2026-12-03T15:00:00Z' },
    seven_day: { used_percentage: 60 },
  },
};

async function rich(target: 'claude' | 'agy', input: unknown) {
  const result = await invoke(
    [target === 'agy' ? 'agy-statusline' : 'claude-statusline', '--rich'],
    JSON.stringify(input),
    { NO_COLOR: '' },
  );
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return result.stdout;
}

it('accepts a Claude account flag, falls back to the environment, and ignores invalid labels', async () => {
  const stdin = JSON.stringify(claudeStatus);
  expect(
    await invoke(['claude-statusline', '--account', 'alpha', '--print'], stdin, { TABANE_ACCOUNT: 'beta' }),
  ).toEqual({ code: 0, stdout: '5h 80% · 7d 60%\n', stderr: '' });
  expect(await invoke(['claude-statusline', '--account', 'invalid@label'], stdin, { TABANE_ACCOUNT: 'beta' })).toEqual({
    code: 0,
    stdout: '',
    stderr: '',
  });
  expect(await invoke(['claude-statusline', '--account=INVALID'], stdin, { TABANE_ACCOUNT: 'also invalid' })).toEqual({
    code: 0,
    stdout: '',
    stderr: '',
  });
  expect(await invoke(['claude-statusline', '--account', '-invalid', '--print'], stdin)).toEqual({
    code: 0,
    stdout: '5h 80% · 7d 60%\n',
    stderr: '',
  });
  expect(await invoke(['claude-statusline', '--account', '--print'], stdin)).toEqual({
    code: 0,
    stdout: '5h 80% · 7d 60%\n',
    stderr: '',
  });
  expect(await invoke(['claude-statusline', '--account', 'claude-statusline'], stdin)).toEqual({
    code: 0,
    stdout: '',
    stderr: '',
  });
  await invoke(['claude-statusline'], stdin);
  const text = await readFile(join(stateHome, 'tabane', 'claude-status.json'), 'utf-8');
  expect(JSON.parse(text)).toMatchObject({
    accounts: {
      'acct:alpha': { account: 'alpha' },
      'acct:beta': { account: 'beta' },
      'acct:claude-statusline': { account: 'claude-statusline' },
    },
  });
  expect(JSON.parse(text)).not.toHaveProperty('account');
  expect(text).not.toMatch(/invalid@label|also invalid|INVALID/);
});

describe('hook --print', () => {
  it('prints Claude percentages when the snapshot cannot be saved', async () => {
    await writeFile(stateHome, 'blocked');
    const stdin = JSON.stringify({
      rate_limits: { five_hour: { used_percentage: 42 }, seven_day: { used_percentage: 63 } },
    });
    expect(await invoke(['claude-statusline', '--print'], stdin)).toEqual({
      code: 0,
      stdout: '5h 42% · 7d 63%\n',
      stderr: '',
    });
  });

  it('stays silent when Claude supplies no usable windows', async () => {
    expect(await invoke(['claude-statusline', '--print'], '{"rate_limits":{}}')).toEqual({
      code: 0,
      stdout: '',
      stderr: '',
    });
  });

  it('stays silent when Antigravity keeps a newer quota cycle', async () => {
    const quota = (reset: string) =>
      JSON.stringify({ quota: { 'gemini-5h': { remaining_fraction: 0.25, reset_time: reset } } });
    const args = ['agy-statusline', '--print'];
    expect(await invoke(args, quota('2026-12-03T16:00:00Z'))).toEqual({ code: 0, stdout: '5h 75%\n', stderr: '' });
    expect(await invoke(args, quota('2026-12-03T10:00:00Z'))).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});

describe('rich status lines', () => {
  it('promotes token counts to millions when thousands round to 1000.0', async () => {
    const line = await rich('claude', {
      ...claudeStatus,
      context_window: { ...contextWindow, total_input_tokens: 999_950, total_output_tokens: 999_949 },
    });
    expect(line).toContain('In:1.0M Out:999.9k');
  });

  it('renders Claude metrics and only saves limits in the source snapshot', async () => {
    expect(await rich('claude', claudeStatus)).toBe(
      'Test Model 80.0k/200.0k [####--------] 40% [OK]Good | In:120.0k Out:2.0k | Rem:120.0k ETA:-- | 5h:80% 7d:60%\n' +
        'T:0m | Burn:--/min | Cost:$1.25 | +12/-3lines\n',
    );
    const source = join(stateHome, 'tabane', 'claude-status.json');
    expect(JSON.parse(await readFile(source, 'utf-8'))).toMatchObject({
      observedAt: '2026-12-03T12:00:00.000Z',
      rate_limits: {
        five_hour: { used_percentage: 80, resets_at: '2026-12-03T15:00:00.000Z' },
        seven_day: { used_percentage: 60, resets_at: null },
      },
    });
    const local = join(stateHome, 'tabane', 'statusline-claude.json');
    if (process.platform !== 'win32') expect((await stat(local)).mode & 0o777).toBe(0o600);
    const localContent = await readFile(local, 'utf-8');
    expect(localContent).not.toContain(claudeStatus.cwd);
    expect(localContent).not.toContain(claudeStatus.session_id);
  });

  it('tracks elapsed time and only counts drops greater than 30% within a session', async () => {
    const status = (used: number, session = claudeStatus.session_id, totalIn = 240_000) => ({
      ...claudeStatus,
      session_id: session,
      context_window: {
        ...contextWindow,
        total_input_tokens: totalIn,
        used_percentage: used / 2_000,
        current_usage: { input_tokens: used },
      },
    });
    await rich('claude', status(100_000, claudeStatus.session_id, 120_000));
    now += 120_000;
    const equal = await rich('claude', status(70_000));
    expect(equal).not.toContain('compact:');
    expect(equal).toContain('Rem:130.0k ETA:2m');
    expect(equal).toContain('T:2m | Burn:60.0k/min');
    now += 60_000;
    expect(await rich('claude', status(48_900))).toContain('| compact:1 |');
    now += 60_000;
    expect(await rich('claude', status(20_000))).toContain('| compact:2 |');
    const next = await rich('claude', status(5_000, 'synthetic-other-session'));
    expect(next).not.toContain('compact:');
    expect(next).toContain('T:0m | Burn:--/min');
  });

  it('keeps elapsed time, burn rate and compactions for each of two interleaved sessions', async () => {
    const status = (session: string, used: number, totalIn: number) => ({
      ...claudeStatus,
      session_id: session,
      context_window: { ...contextWindow, total_input_tokens: totalIn, current_usage: { input_tokens: used } },
    });
    const [a, b] = ['synthetic-session-a', 'synthetic-session-b'];
    await rich('claude', status(a, 100_000, 120_000));
    now += 60_000;
    await rich('claude', status(b, 50_000, 1_000_000));
    now += 60_000;
    const compacted = await rich('claude', status(a, 60_000, 240_000));
    expect(compacted).toContain('| compact:1 |');
    expect(compacted).toContain('T:2m | Burn:60.0k/min');
    now += 60_000;
    const other = await rich('claude', status(b, 60_000, 1_060_000));
    expect(other).not.toContain('compact:');
    expect(other).toContain('T:2m | Burn:30.0k/min');
    now += 60_000;
    const later = await rich('claude', status(a, 20_000, 360_000));
    expect(later).toContain('ETA:3m | compact:2 |');
    expect(later).toContain('T:4m | Burn:60.0k/min');

    const content = await readFile(join(stateHome, 'tabane', 'statusline-claude.json'), 'utf-8');
    for (const session of [a, b]) expect(content).not.toContain(session);
  });

  it('remembers the eight most recently rendered sessions within the state file read limit', async () => {
    const status = (session: number) => ({
      ...claudeStatus,
      session_id: `synthetic-session-${session}`,
      context_window: {
        ...contextWindow,
        total_input_tokens: Number.MAX_SAFE_INTEGER,
        current_usage: { input_tokens: Number.MAX_SAFE_INTEGER },
      },
    });
    for (let session = 0; session < 8; session++) await rich('claude', status(session));
    now += 120_000;
    expect(await rich('claude', status(0))).toContain('T:2m');
    const local = join(stateHome, 'tabane', 'statusline-claude.json');
    expect((await stat(local)).size).toBeLessThan(4096);
    await rich('claude', status(8));
    expect(await rich('claude', status(0))).toContain('T:2m');
    expect(await rich('claude', status(2))).toContain('T:2m');
    expect(await rich('claude', status(1))).toContain('T:0m');
  });

  it('measures the burn rate from input tokens added after a session with a large total is first seen', async () => {
    const status = (totalIn: number) => ({
      ...claudeStatus,
      context_window: { ...contextWindow, total_input_tokens: totalIn },
    });
    await rich('claude', status(5_000_000));
    now += 61_000;
    const unchanged = await rich('claude', status(5_000_000));
    expect(unchanged).toContain('In:5.0M');
    expect(unchanged).toContain('Rem:120.0k ETA:-- |');
    expect(unchanged).toContain('T:1m | Burn:--/min');
    now += 59_000;
    const grown = await rich('claude', status(5_060_000));
    expect(grown).toContain('Rem:120.0k ETA:4m');
    expect(grown).toContain('T:2m | Burn:30.0k/min');
    const shrunk = await rich('claude', status(4_000_000));
    expect(shrunk).toContain('Rem:120.0k ETA:-- |');
    expect(shrunk).toContain('T:2m | Burn:--/min');
  });

  it('shows usage, remaining capacity and ETA as unknown when the context usage is not reported', async () => {
    const status = (totalIn: number, context: Record<string, unknown> = {}) => ({
      ...claudeStatus,
      context_window: { total_input_tokens: totalIn, total_output_tokens: 2_000, ...context },
    });
    await rich('claude', status(120_000));
    now += 61_000;
    const unknown = await rich('claude', status(181_000));
    expect(unknown.split('\n')[0]).toBe(
      'Test Model --/200.0k [------------] --% [??]Unknown | In:181.0k Out:2.0k | Rem:-- ETA:-- | 5h:80% 7d:60%',
    );
    expect(unknown).toContain('T:1m | Burn:60.0k/min');

    const empty = await rich('claude', status(181_000, { current_usage: { input_tokens: 0 } }));
    expect(empty).toContain('Test Model 0/200.0k [------------] 0% [OK]Good |');
    expect(empty).toContain('Rem:200.0k ETA:3m |');

    const estimated = await rich('claude', status(181_000, { used_percentage: 25 }));
    expect(estimated).toContain('Test Model 50.0k/200.0k [###---------] 25% [OK]Good |');
    expect(estimated).toContain('Rem:150.0k ETA:2m |');

    const agy = await rich('agy', { ...status(181_000), conversation_id: 'synthetic-conversation-id' });
    expect(agy).toContain('Test Model --/-- [------------] --% [??]Unknown |');
    expect(agy).toContain('Rem:-- ETA:--');
  });

  it('restarts the burn measurement when a saved state predates the input baseline', async () => {
    const status = (totalIn: number) => ({
      ...claudeStatus,
      context_window: { ...contextWindow, total_input_tokens: totalIn },
    });
    await rich('claude', status(5_000_000));
    const local = join(stateHome, 'tabane', 'statusline-claude.json');
    const { baselineIn, ...legacy } = JSON.parse(await readFile(local, 'utf-8')) as Record<string, unknown>;
    expect(baselineIn).toBe(5_000_000);
    await writeFile(local, JSON.stringify({ ...legacy, compactions: 2 }));
    now += 600_000;
    const upgraded = await rich('claude', status(5_000_000));
    expect(upgraded).toContain('| compact:2 |');
    expect(upgraded).toContain('T:0m | Burn:--/min');
    now += 120_000;
    expect(await rich('claude', status(5_120_000))).toContain('T:2m | Burn:60.0k/min');
  });

  it('renders agy details, uses conversation identity, and saves quota separately', async () => {
    const status = {
      model,
      conversation_id: 'synthetic-conversation-id',
      context_window: { ...contextWindow, current_usage: undefined },
      quota: {
        '3p-5h': { remaining_fraction: 0.1, reset_time: '2026-12-03T15:00:00Z' },
        '3p-weekly': { remaining_fraction: 0.5 },
      },
      cost: { total_usd: 0 },
      agent_state: 'tool_use',
      cycle_mode: 'review',
      subagents: [{ status: 'running' }, { status: 'done' }, { status: 'running' }],
      task_count: 3,
      artifact_count: 4,
    };
    expect(await rich('agy', status)).toBe(
      'Test Model 80.0k/200.0k [####--------] 40% [OK]Good | In:120.0k Out:2.0k | Rem:120.0k ETA:-- | 3p-5h:90% 3p-7d:50%\n' +
        'T:0m | Burn:--/min | Cost:$0.00 | State:tool (review) | sub:2 task:3 art:4\n',
    );
    now += 120_000;
    const partial = await rich('agy', {
      ...status,
      context_window: { ...status.context_window, total_input_tokens: 240_000 },
      cost: { total_usd: '1.25' },
      task_count: 0,
      artifact_count: 0,
    });
    expect(partial.split('\n')[1]).toBe('T:2m | Burn:60.0k/min | State:tool (review) | sub:2');
    const source = join(stateHome, 'tabane', 'agy-status.json');
    expect(JSON.parse(await readFile(source, 'utf-8'))).toEqual({
      observedAt: '2026-12-03T12:02:00.000Z',
      quota: {
        '3p-5h': { remaining_fraction: 0.1, reset_time: '2026-12-03T15:00:00.000Z' },
        '3p-weekly': { remaining_fraction: 0.5, reset_time: null },
      },
    });
    const local = await stat(join(stateHome, 'tabane', 'statusline-agy.json'));
    if (process.platform !== 'win32') expect(local.mode & 0o777).toBe(0o600);
  });

  it.each([
    [49, '[OK]Good', 32],
    [50, '[!!]Caution', 33],
    [70, '[!!]Warning', 33],
    [90, '[XX]Critical', 31],
    [120, '[XX]Critical', 31],
  ])('colors the zone at %i percent and keeps the bar 12 characters wide', async (pct, zone, color) => {
    const result = await invoke(
      ['claude-statusline', '--rich'],
      JSON.stringify({ ...claudeStatus, context_window: { ...contextWindow, used_percentage: pct } }),
    );
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain(`\u001b[${color}m${zone}\u001b[0m`);
    expect(result.stdout).toMatch(/\[[#-]{12}\]/);
    expect(result.stdout).toContain('5h:\u001b[31m80%');
    expect(result.stdout).toContain('7d:\u001b[33m60%');
  });

  it('renders when writing either snapshot or local state fails', async () => {
    await writeFile(stateHome, 'blocked');
    expect(await rich('claude', claudeStatus)).toContain('Test Model');
    expect(await rich('agy', { model })).toContain('State:idle');
  });

  it('handles malformed input and strips terminal control characters from partial status', async () => {
    for (const target of ['claude-statusline', 'agy-statusline']) {
      expect(await invoke([target, '--rich'], 'not JSON')).toEqual({ code: 0, stdout: '', stderr: '' });
    }
    const partial = await rich('agy', {
      model: { display_name: 'Test\nModel' },
      agent_state: 'working',
      cycle_mode: '\u001b[2J',
      context_window: { context_window_size: 'invalid' },
      quota: { 'gemini-5h': { remaining_fraction: 0.25 } },
    });
    expect(partial.trimEnd().split('\n')).toHaveLength(2);
    expect(partial).toContain('5h:75%');
    expect(partial).not.toContain('\u001b');
  });
});

const codexDefinition = [
  'status_line = [',
  '  "model-with-reasoning",',
  '  "context-used",',
  '  "context-remaining",',
  '  "used-tokens",',
  '  "five-hour-limit",',
  '  "weekly-limit",',
  '  "estimated-thread-cost",',
  '  "run-state",',
  '  "git-branch",',
  ']',
].join('\n');

async function put(relativePath: string, content: string | Buffer) {
  const path = join(home, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

describe('hook install', () => {
  it('installs all three settings, keeps unrelated settings, and can be rerun', async () => {
    const claude = await put('.claude/settings.json', '{"enabledPlugins":{"example":true}}');
    const agy = await put('.gemini/antigravity-cli/settings.json', '{"theme":"dark"}');
    const codex = await put(
      '.codex/config.toml',
      '# retain\n[tui]\nanimations = false\n[other]\nstatus_line = ["keep"]\n',
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await invoke(['install', 'all']);
      expect(result).toMatchObject({ code: 0, stderr: '' });
      for (const path of [claude, agy, codex]) expect(result.stdout).toContain(path);
    }
    expect(JSON.parse(await readFile(claude, 'utf-8'))).toEqual({
      enabledPlugins: { example: true },
      statusLine: { type: 'command', command: 'tabane hook claude-statusline --rich' },
    });
    expect(JSON.parse(await readFile(agy, 'utf-8'))).toEqual({
      theme: 'dark',
      statusLine: { type: 'command', command: 'tabane hook agy-statusline --rich' },
    });
    const content = await readFile(codex, 'utf-8');
    expect(content).toContain(codexDefinition);
    expect(content.split('model-with-reasoning')).toHaveLength(2);
    expect(content.replace(`${codexDefinition}\n`, '')).toBe(
      '# retain\n[tui]\nanimations = false\n[other]\nstatus_line = ["keep"]\n',
    );
  });

  it.each([
    ['claude', '.claude/settings.json'],
    ['agy', '.gemini/antigravity-cli/settings.json'],
  ])('protects an existing %s status line and backs it up when forced', async (client, relativePath) => {
    const original = '{"statusLine":{"type":"command","command":"synthetic-tool"},"theme":"dark"}\r\n';
    const path = await put(relativePath, original);
    const refused = await invoke(['install', 'all']);
    expect(refused).toMatchObject({ code: 1, stdout: '' });
    expect(refused.stderr).toContain('existing status line');
    expect(refused.stderr).toContain('--force');
    expect(await readFile(path, 'utf-8')).toBe(original);
    expect(await readdir(home)).toEqual([relativePath.split('/')[0]]);
    expect(await readdir(dirname(path))).toEqual(['settings.json']);

    const dryRun = await invoke(['install', client, '--force', '--dry-run']);
    expect(dryRun.code).toBe(0);
    expect(await readdir(dirname(path))).toEqual(['settings.json']);

    const backup = path + '.tabane-backup-2026-12-03T12-00-00.000Z';
    const forced = await invoke(['install', client, '--force']);
    expect(forced).toMatchObject({ code: 0, stderr: '' });
    expect(forced.stdout).toContain(backup);
    expect(await readFile(backup, 'utf-8')).toBe(original);
    if (process.platform !== 'win32') expect((await stat(backup)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf-8'))).toEqual({
      statusLine: { type: 'command', command: `tabane hook ${client}-statusline --rich` },
      theme: 'dark',
    });
  });

  it('preserves the original formatting of an already configured JSON status line', async () => {
    const original = '{"statusLine":{"command":"tabane hook claude-statusline --rich","type":"command"}}';
    const path = await put('.claude/settings.json', original);
    const result = await invoke(['install', 'claude']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('Already configured');
    expect(await readFile(path, 'utf-8')).toBe(original);
  });

  it('protects a Codex status line from individual and bulk installs and backs it up when forced', async () => {
    const original = '[tui]\r\nstatus_line=["model-name","git-branch"]\r\n';
    const path = await put('.codex/config.toml', original);
    for (const target of ['codex', 'all']) {
      const refused = await invoke(['install', target]);
      expect(refused).toMatchObject({ code: 1, stdout: '' });
      expect(refused.stderr).toContain(path);
      expect(refused.stderr).toContain('--force');
      expect(await readFile(path, 'utf-8')).toBe(original);
      expect(await readdir(home)).toEqual(['.codex']);
    }

    expect(await invoke(['install', 'codex', '--force', '--dry-run'])).toMatchObject({ code: 0 });
    expect(await readdir(dirname(path))).toEqual(['config.toml']);
    const backup = path + '.tabane-backup-2026-12-03T12-00-00.000Z';
    const forced = await invoke(['install', 'codex', '--force']);
    expect(forced).toMatchObject({ code: 0, stderr: '' });
    expect(forced.stdout).toContain(backup);
    expect(await readFile(backup, 'utf-8')).toBe(original);
    if (process.platform !== 'win32') expect((await stat(backup)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, 'utf-8')).toBe(
      ('[tui]\n' + codexDefinition.replace('status_line = ', 'status_line=') + '\n').replaceAll('\n', '\r\n'),
    );
  });

  it('writes the Codex status line under CODEX_HOME when it is set', async () => {
    const codexHome = join(home, 'custom-codex');
    const variables = { CODEX_HOME: codexHome };
    const path = join(codexHome, 'config.toml');

    const dryRun = await invoke(['install', 'codex', '--dry-run'], '', variables);
    expect(dryRun).toMatchObject({ code: 0, stderr: '' });
    expect(dryRun.stdout).toContain(path);

    const result = await invoke(['install', 'codex'], '', variables);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain(path);
    expect(await readFile(path, 'utf-8')).toBe('[tui]\n' + codexDefinition + '\n');
    expect(await readdir(home)).toEqual(['custom-codex']);

    expect(await invoke(['install', 'codex'], '', { CODEX_HOME: '' })).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(join(home, '.codex', 'config.toml'), 'utf-8')).toBe('[tui]\n' + codexDefinition + '\n');
  });

  it('writes the Claude status line under CLAUDE_CONFIG_DIR when it is set', async () => {
    const configDir = join(home, 'custom-claude');
    const path = join(configDir, 'settings.json');
    const result = await invoke(['install', 'claude'], '', { CLAUDE_CONFIG_DIR: configDir });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain(path);
    expect(JSON.parse(await readFile(path, 'utf-8'))).toEqual({
      statusLine: { type: 'command', command: 'tabane hook claude-statusline --rich' },
    });
    expect(await readdir(home)).toEqual(['custom-claude']);
  });

  it('leaves an equivalent Codex status line byte-for-byte intact', async () => {
    const original =
      '[tui]\n' + codexDefinition.replaceAll('"', "'").replaceAll(',\n', ', ').replaceAll('\n  ', ' ') + '\n';
    const path = await put('.codex/config.toml', original);
    const result = await invoke(['install', 'codex']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('Already configured');
    expect(await readFile(path, 'utf-8')).toBe(original);
  });

  it('replaces only the old Codex definition, including a multiline array with quoted brackets', async () => {
    const before = 'text = """\n[tui]\nstatus_line = ["leave this"]\n"""\n["tui"] # heading\n';
    const original = '  "status_line" = [\n  "old ]", # ]\n  "old #",\n  ] # keep this\n';
    const after = 'animations = false\n[[other]]\nstatus_line = ["keep"]\n';
    const path = await put('.codex/config.toml', before + original + after);
    expect(await invoke(['install', 'codex', '--force'])).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(path, 'utf-8')).toBe(
      before + codexDefinition.replace('status_line = ', '  "status_line" = ') + ' # keep this\n' + after,
    );
  });

  it.each([String.raw`"st\u0061tus_line"`, String.raw`"status\U0000005Fline"`])(
    'updates the Unicode-escaped Codex status-line key %s in place',
    async (key) => {
      const prefix = String.raw`["t\u0075i"]` + '\n';
      const path = await put('.codex/config.toml', prefix + key + ' = ["old"] # retain\n');

      expect(await invoke(['install', 'codex', '--force'])).toMatchObject({ code: 0, stderr: '' });
      expect(await readFile(path, 'utf-8')).toBe(prefix + codexDefinition.replace('status_line', key) + ' # retain\n');
    },
  );

  it.skipIf(process.platform === 'win32')('writes through a symlinked settings file and keeps the link', async () => {
    const target = join(home, 'dotfiles', 'claude-settings.json');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, '{"model":"synthetic"}\n');
    const link = join(home, '.claude', 'settings.json');
    await mkdir(dirname(link), { recursive: true });
    await symlink(target, link);

    expect(await invoke(['install', 'claude'])).toMatchObject({ code: 0, stderr: '' });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const written: unknown = JSON.parse(await readFile(target, 'utf-8'));
    expect(written).toHaveProperty('model', 'synthetic');
    expect(written).toHaveProperty('statusLine');
  });

  it('leaves Codex settings untouched when the proposed TOML has conflicting keys', async () => {
    const original = '[tui.status_line]\nsynthetic = true\n';
    const path = await put('.codex/config.toml', original);

    expect(await invoke(['install', 'codex'])).toMatchObject({ code: 1, stdout: '' });
    expect(await readFile(path, 'utf-8')).toBe(original);
  });

  it('appends a Codex tui section and preserves line endings', async () => {
    const path = await put('.codex/config.toml', '# heading\r\n[other]\r\nstatus_line = ["keep"]');
    expect(await invoke(['install', 'codex'])).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(path, 'utf-8')).toBe(
      ('# heading\n[other]\nstatus_line = ["keep"]\n\n[tui]\n' + codexDefinition + '\n').replaceAll('\n', '\r\n'),
    );
  });

  it.each([
    ['dotted key', 'tui.notifications = true'],
    ['quoted dotted key', String.raw`"t\u0075i" . notifications = true`],
    ['inline table', '\'tui\' = { animations = false, status_line = ["old"] }'],
  ])('preserves a Codex config with a top-level tui %s and reports manual setup', async (_format, setting) => {
    const original = '# retain\n' + setting + ' # keep\n[other]\nstatus_line = ["unrelated"]\n';
    const path = await put('.codex/config.toml', original);

    for (const args of [[], ['--dry-run']]) {
      const result = await invoke(['install', 'codex', ...args]);
      expect(result).toMatchObject({ code: 1, stdout: '' });
      expect(result.stderr).toContain(path);
      expect(result.stderr).toContain('Configure tui.status_line manually');
      expect(await readFile(path, 'utf-8')).toBe(original);
    }
  });

  it('adds a root tui table when another table has its own tui settings', async () => {
    const original = '[other]\ntui.notifications = true\n';
    const path = await put('.codex/config.toml', original);
    expect(await invoke(['install', 'codex'])).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(path, 'utf-8')).toBe(original + '\n[tui]\n' + codexDefinition + '\n');
  });

  it('shows the dry-run changes without modifying or creating any files', async () => {
    const original = '{"theme":"light"}';
    const path = await put('.claude/settings.json', original);
    const result = await invoke(['install', 'all', '--dry-run', '--command', "bin with 'space"]);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain(path);
    expect(result.stdout).toContain(join(home, '.gemini', 'antigravity-cli', 'settings.json'));
    expect(result.stdout).toContain(join(home, '.codex', 'config.toml'));
    expect(result.stdout).toContain('hook claude-statusline --rich');
    expect(result.stdout).toContain('hook agy-statusline --rich');
    expect(result.stdout).toContain(codexDefinition);
    expect(await readFile(path, 'utf-8')).toBe(original);
    expect(await readdir(home)).toEqual(['.claude']);
    expect(await invoke(['install', 'agy', '--command', "bin with 'space"])).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(await readFile(join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf-8'))).toEqual({
      statusLine: { type: 'command', command: "'bin with '\\''space' hook agy-statusline --rich" },
    });
  });

  it.each([
    ['claude', '.claude/settings.json', '{"model":"private-value', '"}'],
    ['codex', '.codex/config.toml', 'model = "private-value', '"\n'],
  ])('rejects invalid UTF-8 in %s settings before writing any files', async (client, relativePath, prefix, suffix) => {
    const original = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from(suffix)]);
    const path = await put(relativePath, original);
    const other = await put('.gemini/antigravity-cli/settings.json', '{"theme":"dark"}');

    for (const target of [client, 'all']) {
      const result = await invoke(['install', target]);
      expect(result).toMatchObject({ code: 1, stdout: '' });
      expect(result.stderr).toContain(path);
      expect(result.stderr).toContain('UTF-8');
      expect(result.stderr).not.toContain('private-value');
      expect(await readFile(path)).toEqual(original);
      expect(await readFile(other, 'utf-8')).toBe('{"theme":"dark"}');
      expect((await readdir(home)).sort()).toEqual([dirname(relativePath), '.gemini']);
    }
  });

  it('rejects invalid JSON without overwriting it or printing its contents', async () => {
    const original = '{"private setting":';
    const path = await put('.claude/settings.json', original);
    const result = await invoke(['install', 'claude']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(path);
    expect(result.stderr).not.toContain(original);
    expect(await readFile(path, 'utf-8')).toBe(original);
  });
});
