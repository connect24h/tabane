import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAppConfig } from '../src/app/config.ts';
import type { AppContext } from '../src/app/context.ts';
import { loadDashboardInput } from '../src/app/dashboard-data.ts';
import { main } from '../src/cli/main.ts';
import { decrypt, parseIdentityFile } from '../src/crypto/age.ts';
import { renderDashboard } from '../src/dashboard/render.ts';

let home: string;
let ctx: AppContext;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'tabane-cli-'));
  ctx = {
    environment: { platform: 'linux', homeDir: home, variables: {} },
    localTimeZone: 'UTC',
    now: () => new Date('2026-12-03T12:00:00Z'),
    fetch: () => Promise.reject(new Error('Unexpected network request')),
    run: () => Promise.reject(new Error('Unexpected command')),
  };
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function invoke(args: readonly string[], stdin = '') {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    context: ctx,
    stdout: {
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      write: (text) => {
        stderr += text;
      },
    },
    stdin: Readable.from([stdin]),
    exitCode: () => undefined,
  });
  return { code, stdout, stderr };
}

const claudeSession = '00000000-0000-4000-8000-00000000000a';
const codexSession = '00000000-0000-4000-8000-00000000000b';
const unassignedSession = '00000000-0000-4000-8000-00000000000c';
const workspaceName = '<synthetic> ' + 'x'.repeat(38);

function herdrSnapshot() {
  return JSON.stringify({
    result: {
      snapshot: {
        agents: [
          { agent: 'claude', workspace_id: 'w1', agent_session: { kind: 'id', value: claudeSession.toUpperCase() } },
          { agent: 'codex', workspace_id: 'w1', agent_session: { kind: 'id', value: codexSession } },
          { agent: 'claude', workspace_id: 'w1', agent_session: { kind: 'opaque', value: unassignedSession } },
          { agent: 'agy', workspace_id: 'w1' },
        ],
        workspaces: [{ workspace_id: 'w1', label: `\u0000${workspaceName}drawn out\u202e` }],
      },
    },
  });
}

async function initHerdr() {
  const manifest = join(home, 'sources.json');
  const bin = join(home, 'herdr');
  await writeFile(manifest, JSON.stringify({ herdr: { enabled: true, bin } }));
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
  return bin;
}

async function writeWorkspaceLogs(claudeInput = 8) {
  const projects = join(home, '.claude', 'projects', 'synthetic');
  const sessions = join(home, '.codex', 'sessions');
  await Promise.all([mkdir(projects, { recursive: true }), mkdir(sessions, { recursive: true })]);
  const claude = (id: string, timestamp: string, input_tokens: number) =>
    JSON.stringify({ timestamp, message: { id, role: 'assistant', model: 'synthetic', usage: { input_tokens } } });
  const codex = (timestamp: string, input_tokens: number, output_tokens: number) =>
    JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens, output_tokens, cached_input_tokens: 3 },
        },
      },
    });
  await Promise.all([
    writeFile(join(projects, `${claudeSession}.jsonl`), claude('m1', '2026-12-03T01:00:00Z', claudeInput)),
    writeFile(join(projects, `${unassignedSession}.jsonl`), claude('m2', '2026-12-03T02:00:00Z', 90)),
    writeFile(
      join(sessions, `rollout-2026-12-02T23-00-00-${codexSession}.jsonl`),
      [codex('2026-12-02T23:00:00Z', 12, 4), codex('2026-12-03T03:00:00Z', 22, 8)].join('\n'),
    ),
  ]);
}

describe('herdr workspace collection', () => {
  it('attributes synthetic Claude and Codex logs by day, truncates labels and keeps session IDs out of ledger and HTML', async () => {
    const bin = await initHerdr();
    await writeWorkspaceLogs();
    const run = vi.fn<AppContext['run']>().mockResolvedValue({ stdout: herdrSnapshot() });
    ctx = { ...ctx, run };
    const collected = await invoke(['collect', '--no-publish']);
    expect(collected).toMatchObject({ code: 0, stderr: '' });
    expect(run).toHaveBeenCalledExactlyOnceWith(bin, ['api', 'snapshot'], { timeoutMs: 1000 });
    const config = await loadAppConfig(ctx);
    const input = await loadDashboardInput(config, ctx);
    const { months } = input;
    expect(months[0]?.workspaces).toEqual({
      '2026-12-02': { [workspaceName]: { codex: 16 } },
      '2026-12-03': { [workspaceName]: { claude: 8, codex: 14 } },
    });
    expect(months[0]?.days['2026-12-03']?.claude?.synthetic?.input).toBe(98);
    const report = join(home, 'report.html');
    expect((await invoke(['build', '-o', report])).code).toBe(0);
    const html = await readFile(report, 'utf8');
    expect(html).toContain('Experimental: uses herdr 0.9 preview API');
    expect(html).toContain(workspaceName.replace('<synthetic>', '&lt;synthetic&gt;'));
    expect(renderDashboard({ ...input, lang: 'ja' })).toContain('実験的：herdr 0.9 のプレビュー版の API を使用');
    if (!config.encryption.enabled) throw new Error('Expected encrypted test ledger');
    const directory = join(home, 'ledger', 'data', 'laptop');
    const identities = parseIdentityFile(await readFile(config.encryption.identityFile, 'utf8'));
    const rawLedger = await decrypt(await readFile(join(directory, '2026-12.json.age')), identities);
    expect(rawLedger).toContain(workspaceName);
    for (const id of [claudeSession, codexSession, unassignedSession]) {
      expect(rawLedger.toLowerCase()).not.toContain(id);
      expect(html.toLowerCase()).not.toContain(id);
    }
    const snapshot = join(home, '.local', 'state', 'tabane', 'herdr-workspaces.json');
    expect((await stat(snapshot)).mode & 0o777).toBe(0o600);
    expect(await readFile(snapshot, 'utf8')).toContain(claudeSession);
    expect(await readdir(directory)).toEqual(['2026-12.json.age']);

    await writeWorkspaceLogs(9);
    const preview = await invoke(['preview']);
    expect(preview).toMatchObject({ code: 0, stderr: '' });
    expect(preview.stdout).toContain('"input": 99');
    expect(preview.stdout).not.toContain('"workspaces"');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(['missing executable', 'timeout', 'malformed snapshot'])(
    'collects usage when herdr returns %s',
    async (failure) => {
      await initHerdr();
      await writeWorkspaceLogs();
      const run = vi.fn<AppContext['run']>();
      if (failure === 'malformed snapshot') {
        run.mockResolvedValue({ stdout: '{"result":{"snapshot":{"agents":[],"workspaces":[{"label":1}]}}}' });
      } else {
        run.mockRejectedValue(new Error('synthetic private output', { cause: failure }));
      }
      ctx = { ...ctx, run };
      expect(await invoke(['collect', '--no-publish'])).toMatchObject({ code: 0, stderr: '' });
      const input = await loadDashboardInput(await loadAppConfig(ctx), ctx);
      const { months } = input;
      expect(months[0]?.days['2026-12-03']?.claude?.synthetic?.input).toBe(98);
      expect(months[0]?.workspaces).toBeUndefined();
      expect(renderDashboard(input)).not.toContain('id="herdr-workspaces-title"');
      await expect(stat(join(home, '.local', 'state', 'tabane', 'herdr-workspaces.json'))).rejects.toThrow();
    },
  );

  it('samples herdr during the hook and uses the saved mapping when the workspace closes', async () => {
    await initHerdr();
    await writeWorkspaceLogs();
    const run = vi.fn<AppContext['run']>().mockResolvedValueOnce({ stdout: herdrSnapshot() });
    run.mockResolvedValue({ stdout: '{"result":{"snapshot":{"agents":[],"workspaces":[]}}}' });
    ctx = { ...ctx, run };
    expect(
      await invoke(['hook', 'claude-statusline', '--print'], '{"rate_limits":{"five_hour":{"used_percentage":42}}}'),
    ).toEqual({ code: 0, stdout: '5h 42%\n', stderr: '' });
    expect(run).toHaveBeenCalledTimes(1);
    expect((await invoke(['collect', '--no-publish'])).code).toBe(0);
    const { months } = await loadDashboardInput(await loadAppConfig(ctx), ctx);
    expect(months[0]?.workspaces?.['2026-12-03']?.[workspaceName]).toEqual({ claude: 8, codex: 14 });
  });

  it('keeps at most 5000 mappings and expires them after 90 days', async () => {
    await initHerdr();
    const agents = Array.from({ length: 5001 }, (_, index) => ({
      agent: 'codex',
      workspace_id: 'w1',
      agent_session: { kind: 'id', value: `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}` },
    }));
    const snapshot = { agents, workspaces: [{ workspace_id: 'w1', label: 'Synthetic' }] };
    const run = vi.fn<AppContext['run']>().mockResolvedValueOnce({ stdout: JSON.stringify({ result: { snapshot } }) });
    run.mockResolvedValue({ stdout: '{"result":{"snapshot":{"agents":[],"workspaces":[]}}}' });
    ctx = { ...ctx, run };
    const path = join(home, '.local', 'state', 'tabane', 'herdr-workspaces.json');
    expect((await invoke(['hook', 'agy-statusline'], '{}')).code).toBe(0);
    expect(JSON.parse(await readFile(path, 'utf8'))).toHaveLength(5000);
    ctx = { ...ctx, now: () => new Date('2027-03-05T12:00:00Z') };
    expect((await invoke(['hook', 'agy-statusline'], '{}')).code).toBe(0);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([]);
  });
});
