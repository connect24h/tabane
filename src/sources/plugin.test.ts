import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TabaneError } from '../core/errors.ts';
import { loadPlugin, parsePluginReading } from './plugin.ts';

const SINCE = new Date('2026-12-01T00:00:00Z');
const ctx = { since: SINCE, now: new Date('2026-12-03T00:00:00Z'), signal: new AbortController().signal };
const posix = process.platform !== 'win32';

let dir: string;
let storage: string;
let options: { storageRoot: string; platform: string };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tabane-plugin-'));
  storage = join(dir, 'storage');
  await mkdir(storage);
  options = { storageRoot: storage, platform: process.platform };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function plugin(name: string, code: string, where = dir): Promise<string> {
  const file = join(where, name);
  await writeFile(file, code, { mode: 0o600 });
  return file;
}

const GOOD = `
export default {
  id: 'my-plugin',
  calls: 0,
  async read({ since, now }) {
    this.calls += 1;
    since.setTime(0);
    return {
      events: [
        { at: '2026-12-02T10:00:00Z', model: 'local-model', tokens: { input: 5, output: 2 }, costUsd: 0.01, prompt: 'dropped' },
        { at: new Date('2026-11-01T00:00:00Z'), model: 'local-model', tokens: { input: 1 } },
      ],
      limits: { windows: [{ name: 'daily', usedPercent: 40 }] },
      calls: this.calls,
    };
  },
};
`;

describe('loadPlugin', () => {
  it('loads a plugin and parses its output', async () => {
    const source = await loadPlugin(await plugin('good.mjs', GOOD), options);
    expect(source.id).toBe('my-plugin');
    const reading = await source.read(ctx);
    expect(reading).toEqual({
      events: [
        {
          at: new Date('2026-12-02T10:00:00Z'),
          model: 'local-model',
          tokens: { input: 5, cachedInput: 0, cacheWrite: 0, output: 2 },
          costUsd: 0.01,
        },
      ],
      limits: { windows: [{ name: 'daily', usedPercent: 40, resetsAt: null }], observedAt: null, notes: [] },
    });
    // The plugin changed its copy of `since`, not ours.
    expect(ctx.since).toEqual(SINCE);
  });

  it('refuses a plugin inside the storage folder', async () => {
    const file = await plugin('evil.mjs', GOOD, storage);
    await expect(loadPlugin(file, options)).rejects.toThrow(/inside the storage folder/);
  });

  it('refuses a symbolic link that points into the storage folder', async () => {
    const target = await plugin('evil.mjs', GOOD, storage);
    const link = join(dir, 'innocent.mjs');
    await symlink(target, link);
    await expect(loadPlugin(link, options)).rejects.toThrow(/inside the storage folder/);
  });

  it('refuses a plugin when the storage path itself is a link to its folder', async () => {
    const linkedStorage = join(dir, 'storage-link');
    await symlink(storage, linkedStorage);
    const file = await plugin('evil.mjs', GOOD, storage);
    await expect(loadPlugin(file, { ...options, storageRoot: linkedStorage })).rejects.toThrow(/inside the storage/);
  });

  it('compares case-insensitively on Windows and macOS', async () => {
    const file = await plugin('evil.mjs', GOOD, storage);
    await expect(loadPlugin(file, { storageRoot: storage.toUpperCase(), platform: 'darwin' })).rejects.toThrow(
      /inside the storage folder/,
    );
  });

  it.runIf(posix)('refuses a plugin other users can write', async () => {
    const file = await plugin('shared.mjs', GOOD);
    await chmod(file, 0o666);
    await expect(loadPlugin(file, options)).rejects.toThrow(/writable by other users/);
  });

  it.each([
    ['a reserved id', `export default { id: 'claude', read() { return { events: [] }; } };`, 'reserved'],
    ['an invalid id', `export default { id: 'Bad Id', read() { return { events: [] }; } };`, 'id'],
    ['no read function', `export default { id: 'ok-id', read: 3 };`, 'read: must be a function'],
    ['no default export', `export const id = 'ok-id';`, 'default export must be'],
  ])('rejects %s', async (_name, code, expected) => {
    const error: unknown = await loadPlugin(await plugin('p.mjs', code), options).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TabaneError);
    expect(String(error)).toContain(expected);
  });

  it('rejects relative paths, missing files and non-module extensions', async () => {
    await expect(loadPlugin('relative.mjs', options)).rejects.toThrow(/absolute/);
    await expect(loadPlugin(join(dir, 'missing.mjs'), options)).rejects.toThrow(/not found/);
    await expect(loadPlugin(await plugin('data.json', '{}'), options)).rejects.toThrow(/ES module/);
  });

  it('reports a syntax error without quoting the source', async () => {
    const error: unknown = await loadPlugin(await plugin('broken.mjs', 'export default {{ secretToken'), options).catch(
      (e: unknown) => e,
    );
    // Node reports a SyntaxError; under Vitest the module transformer reports a plain Error.
    expect(String(error)).toMatch(/cannot load plugin .*broken\.mjs \((Syntax)?Error\)/);
    expect(error instanceof Error ? error.message : '').not.toContain('secretToken');
  });

  it('wraps a failing read with the plugin id', async () => {
    const file = await plugin('fails.mjs', `export default { id: 'flaky', read() { throw new Error('boom'); } };`);
    await expect((await loadPlugin(file, options)).read(ctx)).rejects.toThrow('plugin flaky failed: boom');
  });
});

describe('parsePluginReading', () => {
  it.each([
    ['a non-object', 42],
    ['negative tokens', { events: [{ at: 0, model: 'm', tokens: { input: -1 } }] }],
    ['a prototype model name', { events: [{ at: 0, model: '__proto__' }] }],
    ['too many limit windows', { events: [], limits: { windows: Array.from({ length: 11 }, () => ({ name: 'w' })) } }],
    ['a malformed reset time', { events: [], limits: { windows: [{ name: 'w', resetsAt: 'tomorrow' }] } }],
    [
      'a reset time without an offset',
      { events: [], limits: { windows: [{ name: 'w', resetsAt: '2026-12-03T00:00:00' }] } },
    ],
    ['an observation date without a time', { events: [], limits: { windows: [], observedAt: '2026-12-03' } }],
    [
      'an observation time without an offset',
      { events: [], limits: { windows: [], observedAt: '2026-12-03T00:00:00' } },
    ],
  ])('rejects %s', (_name, raw) => {
    expect(() => parsePluginReading(raw, 'p', ctx)).toThrow(TabaneError);
  });

  it('drops only the event with an unparseable timestamp', () => {
    const events = [
      { at: 'yesterday', model: 'm' },
      { at: ctx.now.toISOString(), model: 'm' },
    ];
    expect(parsePluginReading({ events }, 'p', ctx)).toMatchObject({
      events: [{ at: ctx.now }],
      droppedEvents: 1,
    });
  });

  it('accepts epoch milliseconds and fills defaults', () => {
    const at = Date.parse('2026-12-02T00:00:00Z');
    expect(parsePluginReading({ events: [{ at, model: 'm' }] }, 'p', ctx)).toEqual({
      events: [
        { at: new Date(at), model: 'm', tokens: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 }, costUsd: null },
      ],
    });
  });

  it('accepts limit timestamps with explicit offsets', () => {
    const limits = {
      windows: [{ name: 'daily', usedPercent: 40, resetsAt: '2026-12-04T09:00:00+09:00' }],
      observedAt: '2026-12-03T00:00:00Z',
      notes: [],
    };
    expect(parsePluginReading({ events: [], limits }, 'p', ctx).limits).toEqual(limits);
  });
});
