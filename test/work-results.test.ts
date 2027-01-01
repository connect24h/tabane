import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context.ts';
import { initMachine } from '../src/app/init.ts';
import { main } from '../src/cli/main.ts';
import { decrypt, encrypt, parseIdentityFile, recipientOf } from '../src/crypto/age.ts';
import { loadAppConfig } from '../src/app/config.ts';

const results = {
  schema: 'tabane-work-results/v1',
  generatedAt: '2026-12-03T11:00:00Z',
  days: 7,
  projects: [
    {
      id: 'test.project_1',
      done: 11,
      failed: 12,
      rejected: 13,
      waiting: { merge: 14, proposals: 15, attention: 16 },
      recent: [{ id: 1, title: '<script>synthetic</script>', status: 'done', finishedAt: '2026-12-03T10:30:00Z' }],
    },
  ],
};

describe('work results in a folder ledger', () => {
  let home: string;
  let ledger: string;
  let ctx: AppContext;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'tabane-work-results-'));
    ledger = join(home, 'ledger');
    ctx = {
      environment: {
        platform: process.platform,
        homeDir: home,
        variables: { TABANE_CONFIG_DIR: join(home, 'config') },
      },
      localTimeZone: 'UTC',
      now: () => new Date('2026-12-03T12:00:00Z'),
      fetch: () => Promise.reject(new Error('Unexpected network request')),
      run: () => Promise.reject(new Error('Unexpected subprocess')),
    };
    await initMachine({ env: 'laptop', storage: { type: 'folder', path: ledger }, timeZone: 'UTC' }, ctx);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  async function invoke(args: readonly string[], input = '') {
    let stdout = '';
    let stderr = '';
    const code = await main(args, {
      stdin: (async function* () {
        await Promise.resolve();
        yield Buffer.from(input);
      })(),
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
      context: ctx,
    });
    return { code, stdout, stderr };
  }

  async function dashboardIdentity() {
    const file = (await loadAppConfig(ctx)).dashboard.identityFile;
    if (file === undefined) throw new Error('Expected a dashboard identity');
    const identities = parseIdentityFile(await readFile(file, 'utf8'));
    const recipient = await recipientOf(identities[0] ?? '');
    return { identities, recipient };
  }

  it('round trips only numeric session metrics through the encrypted ledger', async () => {
    const path = join(home, 'trace.json');
    const row = {
      taskId: 7,
      harness: 'codex',
      review: null,
      startedAt: 1,
      durationMs: 2,
      events: 3,
      tokens: 4,
      toolCalls: 1,
      toolErrors: 0,
      anomalies: {},
    };
    const trace = { until: 123, partial: false, rows: [row] };
    const args = ['work-results', 'publish', '--trace-file', path];
    await writeFile(path, JSON.stringify(trace));
    expect((await invoke(args, JSON.stringify(results))).code).toBe(0);
    const output = await invoke(['work-results', 'export']);
    expect(output.code).toBe(0);
    expect(output.stdout).not.toContain('synthetic');
    expect(JSON.parse(output.stdout)).toMatchObject({
      local: 'laptop',
      snapshots: [{ env: 'laptop', results: { trace } }],
    });
    await writeFile(path, JSON.stringify({ ...trace, rows: [{ ...row, prompt: 'private' }] }));
    expect((await invoke(args, JSON.stringify(results))).code).toBe(1);
  });

  it('requires consent for linked task previews and keeps the ID when renamed', async () => {
    const path = join(home, 'preview.json');
    const config = join(home, 'config', 'config.json');
    const original = JSON.parse(await readFile(config, 'utf8')) as Record<string, unknown>;
    const rename = (displayName: string) => writeFile(config, JSON.stringify({ ...original, displayName }));
    await rename('Workshop');
    const rows = [
      {
        taskId: 7,
        harness: 'codex',
        review: null,
        startedAt: 1,
        durationMs: 2,
        events: 3,
        tokens: 4,
        toolCalls: 1,
        toolErrors: 0,
        anomalies: {},
      },
    ];
    const preview = { title: 'Demo', summary: 'Short sample' };
    const trace = { until: 123, partial: false, rows, tasks: { '7': preview } };
    const args = ['work-results', 'publish', '--trace-file', path];
    const consent = [...args, '--share-task-text'];
    await writeFile(path, JSON.stringify(trace));
    expect((await invoke(args, JSON.stringify(results))).code).toBe(1);
    expect((await invoke(['work-results', 'publish'], JSON.stringify({ ...results, trace }))).code).toBe(1);
    expect((await invoke(consent, JSON.stringify(results))).code).toBe(0);
    await rename('Studio');
    const output = await invoke(['work-results', 'export']);
    expect(JSON.parse(output.stdout)).toMatchObject({
      local: 'laptop',
      displayName: 'Studio',
      snapshots: [{ env: 'laptop', results: { displayName: 'Workshop', trace } }],
    });
    expect(output.stdout).not.toContain('synthetic');
    for (const tasks of [
      { '8': preview },
      { '7': { ...preview, prompt: 'hidden' } },
      { '7': { ...preview, title: 'x'.repeat(202) } },
    ]) {
      await writeFile(path, JSON.stringify({ ...trace, tasks }));
      expect((await invoke(consent, JSON.stringify(results))).code).toBe(1);
    }
  });

  it('publishes encrypted stdin and atomically replaces it with an explicit input file', async () => {
    const { identities } = await dashboardIdentity();
    const dir = join(ledger, 'work');
    const output = join(dir, 'laptop.json.age');
    expect(await invoke(['work-results', 'publish'], JSON.stringify(results))).toMatchObject({ code: 0, stderr: '' });
    const first = await readFile(output);
    expect(first.includes('synthetic')).toBe(false);
    expect(JSON.parse(await decrypt(first, identities))).toEqual(results);
    const { encryption } = await loadAppConfig(ctx);
    if (!encryption.enabled) throw new Error('Expected encryption in the fixture');
    const machineIdentities = parseIdentityFile(await readFile(encryption.identityFile, 'utf8'));
    expect(JSON.parse(await decrypt(first, machineIdentities))).toEqual(results);

    const input = join(home, 'new-results.json');
    const replacement = { ...results, projects: [] };
    await writeFile(input, JSON.stringify(replacement));
    expect(await invoke(['work-results', 'publish', '--file', input])).toMatchObject({ code: 0, stderr: '' });
    expect(await readdir(dir)).toEqual(['laptop.json.age']);
    const second = await readFile(output);
    expect(JSON.parse(await decrypt(second, identities))).toEqual(replacement);
    expect((await invoke(['work-results', 'publish'], '{')).code).toBe(1);
    expect(await readFile(output)).toEqual(second);
    if (process.platform !== 'win32') expect((await stat(output)).mode & 0o077).toBe(0);
  });

  it('rejects malformed, unsupported and out-of-bounds documents before writing', async () => {
    const project = results.projects[0];
    if (project === undefined) throw new Error('Expected a fixture project');
    const task = project.recent[0];
    const invalid = [
      '{',
      ' '.repeat(4 * 1024 * 1024 + 1),
      ...[
        { ...results, schema: 'tabane-work-results/v2' },
        { ...results, generatedAt: '2026-02-30T00:00:00Z' },
        { ...results, extra: true },
        { ...results, projects: Array.from({ length: 101 }, (_, i) => ({ ...project, id: `project-${i}` })) },
        ...[
          { ...project, id: '../escape' },
          { ...project, done: -1 },
          { ...project, failed: 0.5 },
          { ...project, waiting: { ...project.waiting, unknown: 1 } },
          { ...project, recent: Array.from({ length: 21 }, (_, id) => ({ ...task, id })) },
          { ...project, recent: [{ ...task, title: 'a'.repeat(201) }] },
          { ...project, recent: [{ ...task, status: 'running' }] },
          { ...project, recent: [{ ...task, finishedAt: 'yesterday' }] },
        ].map((project) => ({ ...results, projects: [project] })),
      ].map((document) => JSON.stringify(document)),
    ];
    for (const input of invalid) {
      const result = await invoke(['work-results', 'publish'], input);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Invalid work results');
    }
    await expect(readdir(join(ledger, 'work'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a snapshot that repeats a project ID before writing, without echoing the ID', async () => {
    const project = results.projects[0];
    if (project === undefined) throw new Error('Expected a fixture project');
    const other = { ...project, id: 'other-project' };
    const repeated = { ...results, projects: [project, other, { ...project, done: 3 }] };
    const result = await invoke(['work-results', 'publish'], JSON.stringify(repeated));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Invalid work results: duplicate project ID at projects[2]');
    expect(result.stderr).not.toContain(project.id);
    await expect(readdir(join(ledger, 'work'))).rejects.toMatchObject({ code: 'ENOENT' });

    const distinct = { ...results, projects: [project, other] };
    expect(await invoke(['work-results', 'publish'], JSON.stringify(distinct))).toMatchObject({ code: 0, stderr: '' });
  });

  it('leaves a stored snapshot with a repeated project ID out of the totals and reports it', async () => {
    const project = results.projects[0];
    if (project === undefined) throw new Error('Expected a fixture project');
    const completed = {
      ...project,
      done: 3,
      failed: 0,
      rejected: 0,
      waiting: { merge: 0, proposals: 0, attention: 0 },
    };
    const { recipient } = await dashboardIdentity();
    expect(
      (await invoke(['work-results', 'publish'], JSON.stringify({ ...results, projects: [completed] }))).code,
    ).toBe(0);
    const work = join(ledger, 'work');
    const repeated = { ...results, projects: [completed, completed] };
    await writeFile(join(work, 'desktop.json.age'), await encrypt(JSON.stringify(repeated), [recipient]));
    await writeFile(
      join(work, 'server.json.age'),
      await encrypt(JSON.stringify({ ...results, projects: [completed] }), [recipient]),
    );

    const output = join(home, 'report.html');
    const result = await invoke(['build', '-o', output]);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/Warning: .*list a project ID more than once: work\/desktop\.json\.age/);
    expect(result.stderr).not.toMatch(/work\/(?:laptop|server)\.json\.age/);
    const section = /<section id="work-results"[\s\S]*?<\/section>/.exec(await readFile(output, 'utf8'))?.[0] ?? '';
    expect(section).not.toContain('>desktop<');
    // laptop and server each report 3; the repeated desktop entries add nothing.
    expect(section.match(/<td class="n num">3<\/td>/g)).toHaveLength(2);
    expect(section.match(/<td class="n num">6<\/td>/g)).toHaveLength(1);
    expect(section).not.toMatch(/<td class="n num">(?:9|12)<\/td>/);
  });

  it('requires an encrypted ledger before publishing work results', async () => {
    const path = join(home, 'config', 'config.json');
    await writeFile(
      path,
      JSON.stringify({ env: 'laptop', storage: { type: 'folder', path: ledger }, encryption: { enabled: false } }),
    );
    const result = await invoke(['work-results', 'publish'], JSON.stringify(results));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Work results publication requires encryption');
    await expect(readdir(join(ledger, 'work'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('builds one project card across two environments and warns about unreadable or invalid documents', async () => {
    const output = join(home, 'report.html');
    expect((await invoke(['build', '-o', output])).code).toBe(0);
    expect(await readFile(output, 'utf8')).not.toContain('Task results by project');

    const { recipient } = await dashboardIdentity();
    expect((await invoke(['work-results', 'publish'], JSON.stringify(results))).code).toBe(0);
    const work = join(ledger, 'work');
    const stale = { ...results, generatedAt: '2026-12-02T09:00:00Z' };
    await writeFile(join(work, 'desktop.json.age'), await encrypt(JSON.stringify(stale), [recipient]));
    await writeFile(join(work, 'broken.json.age'), 'invalid ciphertext');
    await writeFile(join(work, 'unknown.json.age'), await encrypt('{"schema":"unknown"}', [recipient]));
    await writeFile(join(work, 'ignored.json'), JSON.stringify(results));
    await writeFile(join(work, '.invalid.json.age'), 'invalid name');

    const result = await invoke(['build', '-o', output]);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/Warning: .*work\/broken\.json\.age/);
    expect(result.stderr).toMatch(/Warning: .*work\/unknown\.json\.age/);
    expect(result.stderr).toContain('invalid environment name');
    expect(result.stderr).not.toContain('ignored.json');
    const html = await readFile(output, 'utf8');
    const section = /<section id="work-results"[\s\S]*?<\/section>/.exec(html)?.[0];
    expect(section).toContain('Task results by project');
    expect(section?.match(/<article /g)).toHaveLength(1);
    expect(section).toContain('laptop');
    expect(section).toContain('desktop');
    expect(section?.match(/>Stale</g)).toHaveLength(1);
    expect(section).toContain('1 h 0 min ago');
    expect(section).toContain('test.project_1');
    for (const count of [11, 12, 13, 14, 15, 16]) {
      expect(section).toContain(`>${count}<`);
      expect(section).toContain(`>${count * 2}<`);
    }
    expect(section).toContain('datetime="2026-12-03T10:30:00Z"');
    expect(section).toContain('&lt;script&gt;synthetic&lt;/script&gt;');
    expect(html).not.toContain('<script>synthetic</script>');
  });
});
