import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { claudeDefaults, createClaudeSource, parseClaudeStatusInput } from './index.ts';

const roots: string[] = [];
const since = new Date('2026-01-02T00:00:00Z');
const ctx = { since, now: new Date('2026-01-03T00:00:00Z'), signal: new AbortController().signal };
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

it('deduplicates assistant messages across files with the last valid line winning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const line = (id: string, output: number, timestamp = since.toISOString(), model = 'claude-sonnet-5') =>
    JSON.stringify({
      timestamp,
      message: {
        id,
        role: 'assistant',
        model,
        usage: { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: output },
      },
    });
  await writeFile(
    join(root, 'a.jsonl'),
    [
      line('same', 1),
      line('old', 10, '2026-01-01T00:00:00Z'),
      line('synthetic', 10, undefined, '<synthetic>'),
      '{broken',
      '{"message":{"usage":{"input_tokens":-1}}}',
      'null',
    ].join('\n'),
  );
  await writeFile(join(root, 'b.jsonl'), [line('same', 9), line('second', 2, undefined, 'unpriced-model')].join('\n'));
  const source = createClaudeSource({ projectsDirs: [root, root], snapshotPaths: [] });
  expect(source.id).toBe('claude');
  const result = await source.read(ctx);
  expect(result.events).toHaveLength(2);
  expect(result.events[0]).toEqual({
    at: since,
    model: 'claude-sonnet-5',
    tokens: { input: 10, cachedInput: 20, cacheWrite: 5, output: 9 },
    costUsd: 0.0001265,
  });
  expect(result.events[1]?.costUsd).toBeNull();
});

it('keeps usage under unknown for null, empty and overlong model names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const lines = [null, '', 'm'.repeat(201)].map((model, index) =>
    JSON.stringify({
      timestamp: since.toISOString(),
      message: { id: `msg-${index}`, role: 'assistant', model, usage: { input_tokens: 10, output_tokens: 2 } },
    }),
  );
  await writeFile(join(root, 'a.jsonl'), lines.join('\n'));

  const { events } = await createClaudeSource({ projectsDirs: [root] }).read(ctx);
  expect(events).toHaveLength(3);
  for (const event of events) {
    expect(event).toMatchObject({ model: 'unknown', tokens: { input: 10, output: 2 }, costUsd: null });
  }
});

it.each([
  { field: 'input_tokens', value: null, expected: { input: 0 } },
  { field: 'output_tokens', value: 1.5, expected: { output: 0 } },
  { field: 'cache_read_input_tokens', value: -1, expected: { cachedInput: 0 } },
  { field: 'cache_creation_input_tokens', value: null, expected: { cacheWrite: 0 } },
  { field: 'cache_creation', value: null, expected: {} },
])('keeps the final counts for a repeated message with malformed $field', async ({ field, value, expected }) => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const line = (usage: Record<string, unknown>) =>
    JSON.stringify({
      timestamp: since.toISOString(),
      message: { id: 'same', role: 'assistant', model: 'claude-sonnet-5', usage },
    });
  const final = { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 9 };
  await writeFile(join(root, 'a.jsonl'), [line({ output_tokens: 1 }), line({ ...final, [field]: value })].join('\n'));

  const { events } = await createClaudeSource({ projectsDirs: [root] }).read(ctx);
  expect(events.map(({ tokens }) => tokens)).toEqual([
    { input: 10, cachedInput: 20, cacheWrite: 5, output: 9, ...expected },
  ]);
});

it('attributes subagent usage to the session that started it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const parent = '11111111-2222-4333-8444-555555555555';
  const named = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  const other = '99999999-8888-4777-8666-555555555555';
  const line = (id: string, output_tokens: number, sessionId?: unknown) =>
    JSON.stringify({
      timestamp: since.toISOString(),
      sessionId,
      message: { id, role: 'assistant', model: 'claude-sonnet-5', usage: { input_tokens: 1, output_tokens } },
    });
  const subagents = join(root, 'project', parent, 'subagents');
  await mkdir(subagents, { recursive: true });
  await mkdir(join(root, 'project', 'notes'), { recursive: true });
  await writeFile(join(root, 'project', `${parent}.jsonl`), [line('top', 1, other), line('shared', 2)].join('\n'));
  await writeFile(
    join(subagents, 'agent-x.jsonl'),
    [line('directory', 4), line('invalid', 8, 'agent-x'), line('non-string', 16, 7), line('named', 32, named)].join(
      '\n',
    ),
  );
  await writeFile(join(root, 'project', 'notes', 'agent-y.jsonl'), line('orphan', 64));
  await writeFile(join(root, 'project', 'loose.jsonl'), line('loose', 128, named));

  const result = await createClaudeSource({ projectsDirs: [root] }).read(ctx);
  const sessionByOutput = new Map(result.events.map((event) => [event.tokens.output, event.sessionId]));
  expect(sessionByOutput).toEqual(
    new Map([
      // A session file keeps the ID in its name whatever its lines say.
      [1, parent],
      [2, parent],
      [4, parent],
      [8, parent],
      [16, parent],
      [32, named.toLowerCase()],
      [64, undefined],
      [128, named.toLowerCase()],
    ]),
  );
  expect(result.events.reduce((sum, { tokens }) => sum + tokens.input + tokens.output, 0)).toBe(255 + 8);
  expect(result.droppedEvents).toBeUndefined();
});

it('ignores a session-like directory name outside the projects root', async () => {
  const outer = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(outer);
  const root = join(outer, '11111111-2222-4333-8444-555555555555', 'projects');
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'project', 'agent-x.jsonl'),
    JSON.stringify({
      timestamp: since.toISOString(),
      message: { id: 'outside', role: 'assistant', usage: { output_tokens: 3 } },
    }),
  );

  const result = await createClaudeSource({ projectsDirs: [root] }).read(ctx);
  expect(result.events).toHaveLength(1);
  expect(result.events[0]).not.toHaveProperty('sessionId');
});

it('counts each omitted Claude message once and keeps messages with a valid copy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const line = (id: string, output_tokens: number, timestamp?: string) =>
    JSON.stringify({ timestamp, message: { id, role: 'assistant', usage: { output_tokens } } });
  const valid = since.toISOString();
  await writeFile(join(root, 'a.jsonl'), [line('first', 4), line('second', 7, valid), line('omitted', 8)].join('\n'));
  await writeFile(join(root, 'b.jsonl'), [line('first', 5, valid), line('second', 9), line('omitted', 10)].join('\n'));

  const result = await createClaudeSource({ projectsDirs: [root] }).read(ctx);
  expect(result.events.map(({ tokens }) => tokens.output).toSorted()).toEqual([5, 7]);
  expect(result.droppedEvents).toBe(1);
});

it('parses status input with epoch or ISO resets and strips unrelated fields', () => {
  const iso = '2026-01-04T00:00:00.000Z';
  const result = parseClaudeStatusInput({
    timestamp: since.getTime() / 1000,
    rate_limits: {
      five_hour: { used_percentage: 120, resets_at: Date.parse(iso) / 1000 },
      seven_day: { used_percentage: 31, resets_at: iso },
    },
    private: 'ignored',
  });
  expect(result).toEqual({
    observedAt: since.toISOString(),
    windows: [
      { name: '5h', usedPercent: 100, resetsAt: iso },
      { name: '7d', usedPercent: 31, resetsAt: iso },
    ],
    notes: [],
  });
  expect(parseClaudeStatusInput({ observedAt: iso }).observedAt).toBe(iso);
  expect(parseClaudeStatusInput(null).windows).toEqual([]);
  expect(
    parseClaudeStatusInput({ rate_limits: { five_hour: { used_percentage: -1, resets_at: 1e100 } } }).windows[0]
      ?.usedPercent,
  ).toBeNull();
});

it('uses the newest valid snapshot and tolerates missing directories and malformed snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const older = join(root, 'older.json');
  const newer = join(root, 'newer.json');
  const invalid = join(root, 'invalid.json');
  await writeFile(
    older,
    JSON.stringify({ timestamp: since.getTime() / 1000, rate_limits: { five_hour: { used_percentage: 12 } } }),
  );
  await writeFile(
    newer,
    JSON.stringify({ observedAt: ctx.now.toISOString(), rate_limits: { five_hour: { used_percentage: 44 } } }),
  );
  await writeFile(invalid, '{broken');
  const result = await createClaudeSource({
    projectsDirs: [join(root, 'missing')],
    snapshotPaths: [newer, invalid, older],
  }).read(ctx);
  expect(result.events).toEqual([]);
  expect(result.limits?.windows[0]?.usedPercent).toBe(44);
  const empty = await createClaudeSource({ projectsDirs: [], snapshotPaths: [join(root, 'missing')] }).read(ctx);
  expect(empty.limits?.windows).toEqual([]);
});

it('computes default paths from injected home, environment and state directories', () => {
  const homeDir = join(tmpdir(), 'synthetic-home');
  const stateDir = join(tmpdir(), 'synthetic-state');
  expect(claudeDefaults({ homeDir, stateDir, env: {} })).toEqual({
    projectsDirs: [join(homeDir, '.config/claude/projects'), join(homeDir, '.claude/projects')],
    snapshotPaths: [join(stateDir, 'claude-status.json')],
  });
  expect(
    claudeDefaults({ homeDir, stateDir, env: { CLAUDE_CONFIG_DIR: join(homeDir, 'custom') } }).projectsDirs,
  ).toEqual([join(homeDir, 'custom/projects')]);
});

it('falls back from empty ids without dropping usage or merging unrelated responses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const record = (ids: object, output: number) =>
    JSON.stringify({
      timestamp: since.toISOString(),
      requestId: '',
      uuid: '',
      ...ids,
      message: { id: '', role: 'assistant', usage: { output_tokens: output } },
    });
  await writeFile(
    join(root, 'empty-ids.jsonl'),
    [
      record({}, 1),
      record({}, 2),
      record({ requestId: 'request-a' }, 3),
      record({ requestId: 'request-b' }, 4),
      record({ uuid: 'uuid-a' }, 5),
      record({ uuid: 'uuid-b' }, 6),
    ].join('\n'),
  );
  const result = await createClaudeSource({ projectsDirs: [root], snapshotPaths: [] }).read(ctx);
  expect(result.events.map((event) => event.tokens.output)).toEqual([1, 2, 3, 4, 5, 6]);
});

it.each([since.getTime() / 1000, since.getTime(), String(since.getTime() / 1000), String(since.getTime())])(
  'accepts seconds and milliseconds for reset epochs (%s)',
  (resets_at) => {
    const result = parseClaudeStatusInput({
      timestamp: since.getTime(),
      rate_limits: { five_hour: { used_percentage: 20, resets_at } },
    });
    expect(result.windows[0]?.resetsAt).toBe(since.toISOString());
    expect(result.observedAt).toBe(since.toISOString());
  },
);

it.each(['', '   ', 1e100, '1e100', 8640000000000000, -1])('ignores invalid reset epochs (%s)', (resets_at) => {
  const input = { rate_limits: { five_hour: { used_percentage: 20, resets_at } } };
  expect(() => parseClaudeStatusInput(input)).not.toThrow();
  expect(parseClaudeStatusInput(input).windows[0]).toEqual({ name: '5h', usedPercent: 20, resetsAt: null });
});

it('accepts null window fields without dropping the other window', () => {
  const result = parseClaudeStatusInput({
    rate_limits: {
      five_hour: { used_percentage: null, resets_at: null },
      seven_day: { used_percentage: 20, resets_at: null },
    },
  });
  expect(result.windows).toEqual([
    { name: '5h', usedPercent: null, resetsAt: null },
    { name: '7d', usedPercent: 20, resetsAt: null },
  ]);
});

it('reads all active saved accounts and uses their individual observation times', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const path = join(root, 'status.json');
  const entry = (
    used_percentage: number,
    observedAt: string,
    account?: string,
    resets_at = '2026-01-04T00:00:00Z',
  ) => ({
    observedAt,
    account,
    rate_limits: { seven_day: { used_percentage, resets_at } },
  });
  await writeFile(
    path,
    JSON.stringify({
      ...entry(99, ctx.now.toISOString(), 'skipped'),
      accounts: {
        'acct:alpha': entry(74, since.toISOString(), 'alpha'),
        'cycle:one': entry(10, ctx.now.toISOString()),
        'cycle:two': entry(50, '2026-01-02T04:00:00Z', 'invalid@label'),
        'acct:expired': entry(22, since.toISOString(), 'expired', '2026-01-01T23:59:00Z'),
        invalid: entry(50, 'bad-date', 'invalid'),
      },
    }),
  );
  const reading = await createClaudeSource({ snapshotPaths: [path, path] }).read(ctx);
  expect(reading.limits).toMatchObject({
    observedAt: ctx.now.toISOString(),
    windows: [
      { name: '7d', usedPercent: 10, observedAt: ctx.now.toISOString() },
      { name: '7d', usedPercent: 50, observedAt: '2026-01-02T04:00:00.000Z' },
      { name: '7d', account: 'alpha', usedPercent: 74, observedAt: since.toISOString() },
    ],
  });
  expect(reading.limits?.windows.map(({ account }) => account)).toEqual([undefined, undefined, 'alpha']);
});

it('labels dedicated legacy profiles, filters the shared file, and deduplicates profile events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const dedicated = join(root, 'dedicated.json');
  const shared = join(root, 'shared.json');
  const payload = (used_percentage: number, observedAt: string, account?: string) => ({
    account,
    observedAt,
    rate_limits: { five_hour: { used_percentage } },
  });
  await Promise.all([
    writeFile(dedicated, JSON.stringify(payload(33, since.toISOString(), 'legacy-label'))),
    writeFile(
      shared,
      JSON.stringify({
        accounts: {
          'acct:beta': payload(47, ctx.now.toISOString(), 'beta'),
          'acct:alpha': payload(99, ctx.now.toISOString(), 'alpha'),
          'acct:unconfigured': payload(80, ctx.now.toISOString(), 'unconfigured'),
          'cycle:unknown': payload(10, ctx.now.toISOString()),
        },
      }),
    ),
    writeFile(
      join(root, 'session.jsonl'),
      JSON.stringify({
        timestamp: since.toISOString(),
        message: { role: 'assistant', id: 'synthetic-message', usage: { input_tokens: 5 } },
      }),
    ),
  ]);
  const result = await createClaudeSource({
    profiles: [
      { name: 'alpha', projectsDirs: [root], snapshotPaths: [dedicated] },
      { name: 'beta', projectsDirs: [root], snapshotPaths: [] },
      { name: 'missing', projectsDirs: [root], snapshotPaths: [] },
    ],
    snapshotPaths: [shared],
  }).read(ctx);
  expect(result.events.map(({ tokens }) => tokens.input)).toEqual([5]);
  expect(result.limits?.windows).toMatchObject([
    { name: '5h', account: 'beta', usedPercent: 47, observedAt: ctx.now.toISOString() },
    { name: '5h', account: 'alpha', usedPercent: 33, observedAt: since.toISOString() },
  ]);

  const single = await createClaudeSource({ snapshotPaths: [dedicated], account: 'default-profile' }).read(ctx);
  expect(single.limits?.windows[0]).toMatchObject({ account: 'default-profile', usedPercent: 33 });
});

const snapshot = (used_percentage: number, account?: string) => ({
  account,
  observedAt: ctx.now.toISOString(),
  rate_limits: { five_hour: { used_percentage } },
});

const fiveHourReadings = (reading: Awaited<ReturnType<ReturnType<typeof createClaudeSource>['read']>>) =>
  (reading.limits?.windows ?? [])
    .filter(({ name }) => name === '5h')
    .map(({ account, usedPercent }) => ({ account, usedPercent }));

it.each(['explicit', 'fallback'])('matches shared snapshots by account with %s paths', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const unlabelled = join(root, 'unlabelled.json');
  const labelled = join(root, 'labelled.json');
  await Promise.all([
    writeFile(unlabelled, JSON.stringify(snapshot(40))),
    writeFile(labelled, JSON.stringify(snapshot(55, 'beta'))),
  ]);
  const aliases = [`${root}/./unlabelled.json`, `${root}/./labelled.json`];
  const result = await createClaudeSource({
    snapshotPaths: mode === 'fallback' ? aliases : [],
    profiles: [
      { name: 'alpha', projectsDirs: [], snapshotPaths: [unlabelled, labelled] },
      { name: 'beta', projectsDirs: [], snapshotPaths: mode === 'explicit' ? aliases : [] },
    ],
  }).read(ctx);
  expect(fiveHourReadings(result)).toEqual([{ account: 'beta', usedPercent: 55 }]);
});

it('treats aliases of a snapshot within one profile as dedicated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const unlabelled = join(root, 'unlabelled.json');
  await writeFile(unlabelled, JSON.stringify(snapshot(40)));
  const dedicated = await createClaudeSource({
    profiles: [{ name: 'alpha', projectsDirs: [], snapshotPaths: [unlabelled, `${root}/./unlabelled.json`] }],
  }).read(ctx);
  expect(fiveHourReadings(dedicated)).toEqual([{ account: 'alpha', usedPercent: 40 }]);
});

it('keeps another account named in a dedicated accounts file out of the profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const other = join(root, 'other.json');
  const unlabelled = join(root, 'unlabelled.json');
  const legacy = join(root, 'legacy.json');
  await Promise.all([
    writeFile(other, JSON.stringify({ accounts: { 'acct:other': snapshot(80, 'other') } })),
    writeFile(unlabelled, JSON.stringify({ accounts: { 'cycle:one': snapshot(20) } })),
    writeFile(legacy, JSON.stringify(snapshot(33, 'legacy-label'))),
  ]);
  const result = await createClaudeSource({
    profiles: [
      { name: 'alpha', projectsDirs: [], snapshotPaths: [other] },
      { name: 'beta', projectsDirs: [], snapshotPaths: [unlabelled] },
      { name: 'gamma', projectsDirs: [], snapshotPaths: [legacy] },
    ],
  }).read(ctx);
  expect(fiveHourReadings(result)).toEqual([
    { account: 'beta', usedPercent: 20 },
    { account: 'gamma', usedPercent: 33 },
  ]);
});

it('dates a window carried over from an earlier reading by its own observation time', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-claude-'));
  roots.push(root);
  const snapshot = join(root, 'status.json');
  const entry = {
    account: 'alpha',
    observedAt: '2026-01-02T12:00:00.000Z',
    rate_limits: {
      five_hour: { used_percentage: 10, resets_at: '2026-01-03T01:00:00Z' },
      seven_day: { used_percentage: 60, resets_at: '2026-01-05T00:00:00Z', observedAt: '2026-01-02T08:00:00.000Z' },
    },
  };
  await writeFile(snapshot, JSON.stringify({ ...entry, accounts: { 'acct:alpha': entry } }));
  const { limits } = await createClaudeSource({ snapshotPaths: [snapshot], account: 'alpha' }).read(ctx);
  expect(limits).toMatchObject({
    observedAt: '2026-01-02T12:00:00.000Z',
    windows: [
      { name: '5h', usedPercent: 10, observedAt: '2026-01-02T12:00:00.000Z' },
      { name: '7d', usedPercent: 60, observedAt: '2026-01-02T08:00:00.000Z' },
    ],
  });
});
