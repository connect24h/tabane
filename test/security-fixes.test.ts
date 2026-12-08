// Regression tests for findings of the pre-release security review.

import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isInsideDir } from '../src/io/paths.ts';
import { parseConfig } from '../src/config/load.ts';
import { getJson, keyResponseSchema } from '../src/sources/openrouter/api.ts';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-sec-'));
  await mkdir(join(root, 'storage', '..evil'), { recursive: true });
  await mkdir(join(root, 'outside'), { recursive: true });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('inside-folder check', () => {
  it('treats a folder named "..evil" as inside the storage folder', async () => {
    expect(await isInsideDir(join(root, 'storage', '..evil', 'plugin.mjs'), join(root, 'storage'))).toBe(true);
  });

  it('resolves a missing child through a symlinked parent before comparing', async () => {
    await mkdir(join(root, 'real', 'storage', '..evil'), { recursive: true });
    await symlink(join(root, 'real'), join(root, 'link'), 'dir');
    const parent = join(root, 'link', 'storage');
    expect(await isInsideDir(join(parent, '..evil', 'missing.mjs'), parent)).toBe(true);
    expect(await isInsideDir(join(root, 'link', 'outside', 'missing.mjs'), parent)).toBe(false);
  });

  it('treats a sibling folder as outside', async () => {
    expect(await isInsideDir(join(root, 'outside', 'plugin.mjs'), join(root, 'storage'))).toBe(false);
  });
});

describe('config', () => {
  const deps = { platform: 'linux', homeDir: '/home/someone', localTimeZone: 'UTC' };
  const base = {
    env: 'laptop',
    storage: { type: 'folder', path: '/data/tabane' },
    encryption: { enabled: false },
  };

  it('accepts a URL in $schema', () => {
    expect(() => parseConfig({ ...base, $schema: 'https://example.invalid/config.schema.json' }, deps)).not.toThrow();
  });

  it('still refuses a URL anywhere else', () => {
    expect(() =>
      parseConfig({ ...base, notify: { webhookUrlFile: 'https://hooks.example.invalid/x' } }, deps),
    ).toThrow();
  });
});

describe('OpenRouter response size', () => {
  it('uses a byte limit without a separate smaller character limit', async () => {
    const text = JSON.stringify({ data: { usage: 1 }, padding: 'é'.repeat(9 * 1024 * 1024) });
    const fetch = (): Promise<Response> => Promise.resolve(new Response(text));
    const result = await getJson(
      '/key',
      'synthetic-key-0000',
      keyResponseSchema,
      { fetch },
      new AbortController().signal,
    );
    expect(result.data.usage).toBe(1);
  });

  it('stops reading a response larger than the limit', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        if (sent > 40) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const fetch = (): Promise<Response> => Promise.resolve(new Response(body, { status: 200 }));
    await expect(
      getJson('/key', 'synthetic-key-0000', keyResponseSchema, { fetch }, new AbortController().signal),
    ).rejects.toThrow(/too large/);
    expect(sent).toBeLessThan(40);
  });
});
