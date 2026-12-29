import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AppContext } from './context.ts';
import { captureHerdrWorkspaces, captureHookWorkspaces } from './herdr-workspaces.ts';

const now = new Date('2026-12-10T12:00:00Z');
const cutoff = now.getTime() - 90 * 24 * 60 * 60 * 1000;

function sessionId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function agent(source: string, index: number, workspaceId = 'workspace') {
  return { agent: source, agent_session: { kind: 'id', value: sessionId(index) }, workspace_id: workspaceId };
}

function snapshot(
  agents: readonly unknown[],
  workspaces: readonly { workspace_id: string; label: string }[] = [{ workspace_id: 'workspace', label: 'Build' }],
) {
  return { stdout: JSON.stringify({ result: { snapshot: { agents, workspaces } } }) };
}

function mapping(index: number, label: string, seenAt = now.getTime()) {
  return { source: 'codex', sessionId: sessionId(index), label, seenAt };
}

async function workspaceFixture() {
  const root = await mkdtemp(join(tmpdir(), 'tabane-herdr-workspaces-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const cachePath = join(root, 'herdr-workspaces.json');
  const run = vi.fn<AppContext['run']>().mockRejectedValue(new Error('herdr unavailable'));
  const ctx: AppContext = {
    environment: {
      platform: process.platform,
      homeDir: root,
      variables: { TABANE_STATE_DIR: root, TABANE_CONFIG_DIR: root },
    },
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run,
  };
  return {
    root,
    cachePath,
    ctx,
    run,
    capture: (enabled = true) => captureHerdrWorkspaces({ enabled }, ctx, now),
    seedCache: (entries: readonly ReturnType<typeof mapping>[]) =>
      writeFile(cachePath, JSON.stringify(entries), { mode: 0o600 }),
  };
}

describe('captureHerdrWorkspaces', () => {
  it('maps native session IDs from known sources to their workspace labels', async () => {
    const { capture, run } = await workspaceFixture();
    run.mockResolvedValueOnce(
      snapshot(
        [
          agent('codex', 1),
          agent('claude', 1, 'docs'),
          agent('unknown', 2),
          { ...agent('codex', 3), agent_session: { kind: 'name', value: sessionId(3) } },
          { ...agent('codex', 4), agent_session: null },
          { ...agent('claude', 5), agent_session: { kind: 'id', value: 'invalid-id' } },
          agent('claude', 6, 'missing'),
        ],
        [
          { workspace_id: 'workspace', label: 'Build' },
          { workspace_id: 'docs', label: 'Docs' },
        ],
      ),
    );

    expect(await capture()).toEqual(
      new Map([
        [`codex:${sessionId(1)}`, 'Build'],
        [`claude:${sessionId(1)}`, 'Docs'],
      ]),
    );
    expect(run).toHaveBeenCalledExactlyOnceWith('herdr', ['api', 'snapshot'], { timeoutMs: 1000 });
  });

  it('removes control and format characters and session IDs before truncating labels to 50 characters', async () => {
    const { capture, run } = await workspaceFixture();
    const label = 'Build' + '🚀'.repeat(45);
    run.mockResolvedValueOnce(
      snapshot(
        [agent('codex', 1), agent('codex', 2, 'empty')],
        [
          { workspace_id: 'workspace', label: `  Bu\u0000i\u200Bld${sessionId(1)}${'🚀'.repeat(46)}  ` },
          { workspace_id: 'empty', label: ` \t\u200B${sessionId(2)} ` },
        ],
      ),
    );

    expect(await capture()).toEqual(new Map([[`codex:${sessionId(1)}`, label]]));
  });

  it('merges by newest seenAt and expires entries older than 90 days', async () => {
    const { cachePath, capture, run, seedCache } = await workspaceFixture();
    const newerSaved = mapping(2, 'Newer saved label', now.getTime() + 1);
    const atCutoff = mapping(3, 'At the cutoff', cutoff);
    await seedCache([
      mapping(1, 'Old label', now.getTime() - 1),
      newerSaved,
      atCutoff,
      mapping(4, 'Expired', cutoff - 1),
    ]);
    run.mockResolvedValueOnce(snapshot([agent('codex', 1), agent('codex', 2)]));

    expect(await capture()).toEqual(
      new Map([
        [`codex:${sessionId(1)}`, 'Build'],
        [`codex:${sessionId(2)}`, newerSaved.label],
        [`codex:${sessionId(3)}`, atCutoff.label],
      ]),
    );
    expect(JSON.parse(await readFile(cachePath, 'utf8'))).toEqual([newerSaved, mapping(1, 'Build'), atCutoff]);
  });

  it('keeps valid cached mappings alongside invalid entries during fallback and refresh', async () => {
    const { cachePath, capture, run, seedCache } = await workspaceFixture();
    const saved = mapping(1, 'Saved', cutoff);
    await seedCache([{ ...mapping(2, 'Invalid'), source: 'unknown' }, saved]);

    expect(await capture()).toEqual(new Map([[`codex:${sessionId(1)}`, 'Saved']]));

    run.mockResolvedValueOnce(snapshot([agent('codex', 3)]));
    await capture();

    expect(JSON.parse(await readFile(cachePath, 'utf8'))).toEqual([mapping(3, 'Build'), saved]);
  });

  it('keeps only the 5000 newest mappings after merging', async () => {
    const { capture, run, seedCache } = await workspaceFixture();
    const saved = Array.from({ length: 5000 }, (_, index) => mapping(index, 'Saved', cutoff + index));
    await seedCache(saved);
    run.mockResolvedValueOnce(snapshot([agent('codex', 5000)]));

    const captured = await capture();

    expect(captured.size).toBe(5000);
    expect(captured.has(`codex:${sessionId(0)}`)).toBe(false);
    expect(captured.get(`codex:${sessionId(1)}`)).toBe('Saved');
    expect(captured.get(`codex:${sessionId(5000)}`)).toBe('Build');
    expect(await capture()).toEqual(captured);
  });

  it.each([
    { failure: 'a command error', stdout: undefined },
    { failure: 'malformed JSON', stdout: '{' },
    { failure: 'an invalid snapshot shape', stdout: '{}' },
  ])('falls back to unexpired cache entries after $failure', async ({ stdout }) => {
    const { capture, run, seedCache } = await workspaceFixture();
    await seedCache([mapping(1, 'Saved', cutoff), mapping(2, 'Expired', cutoff - 1)]);
    if (stdout !== undefined) run.mockResolvedValueOnce({ stdout });

    expect(await capture()).toEqual(new Map([[`codex:${sessionId(1)}`, 'Saved']]));
  });

  it('returns an empty map when the cache path cannot be read as a file', async () => {
    const { cachePath, capture } = await workspaceFixture();
    await mkdir(cachePath);

    expect(await capture()).toEqual(new Map());
  });

  it.each([
    { failure: 'malformed JSON', content: '{' },
    { failure: 'an invalid schema', content: JSON.stringify([{ ...mapping(1, 'Saved'), source: 'unknown' }]) },
  ])('returns an empty map for a cache with $failure', async ({ content }) => {
    const { cachePath, capture } = await workspaceFixture();
    await writeFile(cachePath, content, { mode: 0o600 });

    expect(await capture()).toEqual(new Map());
  });

  it('returns an empty map without running herdr when disabled', async () => {
    const { capture, run, seedCache } = await workspaceFixture();
    await seedCache([mapping(1, 'Saved')]);

    expect(await capture(false)).toEqual(new Map());
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('creates the cache with POSIX mode 0600', async () => {
    const { cachePath, capture, run } = await workspaceFixture();
    run.mockResolvedValueOnce(snapshot([agent('codex', 1)]));

    await capture();

    expect((await stat(cachePath)).mode & 0o777).toBe(0o600);
  });
});

describe('captureHookWorkspaces', () => {
  it('saves a snapshot when the local config enables herdr', async () => {
    const { cachePath, ctx, root, run } = await workspaceFixture();
    await writeFile(
      join(root, 'config.json'),
      JSON.stringify({
        env: 'test',
        storage: { type: 'folder', path: root },
        encryption: { enabled: false },
        sources: { herdr: { enabled: true } },
      }),
      { mode: 0o600 },
    );
    run.mockResolvedValueOnce(snapshot([agent('codex', 1)]));

    await captureHookWorkspaces(ctx);

    expect(JSON.parse(await readFile(cachePath, 'utf8'))).toEqual([mapping(1, 'Build')]);
  });
});
