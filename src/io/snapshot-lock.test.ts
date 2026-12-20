import { mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockSnapshot } from './snapshot-lock.ts';

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, rename: vi.fn(fs.rename) };
});

vi.mock('node:timers/promises', async (importOriginal) => {
  const timers = await importOriginal<{ setTimeout: typeof delay }>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

let root: string;
let snapshot: string;
let lock: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-snapshot-lock-'));
  snapshot = join(root, 'state.json');
  lock = `${snapshot}.lock`;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('lockSnapshot', () => {
  it('leaves no lock or staging directory after acquire and release', async () => {
    const release = await lockSnapshot(snapshot);
    const entries = await readdir(lock);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatch(/^[0-9a-f]{32}$/);
    expect((await readdir(root)).filter((name) => name.startsWith('.tabane-snapshot-'))).toEqual([]);

    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it('makes a second contender wait until the holder releases', async () => {
    const releaseFirst = await lockSnapshot(snapshot);
    const holder = await readdir(lock);
    const retryDelay = vi.mocked(delay);
    retryDelay.mockImplementationOnce(async () => {
      expect(await readdir(lock)).toEqual(holder);
      await releaseFirst();
    });

    const releaseSecond = await lockSnapshot(snapshot);
    expect(retryDelay).toHaveBeenCalledTimes(1);
    await releaseSecond();
    expect(await readdir(root)).toEqual([]);
  });

  it('serializes concurrent contenders without overlapping critical sections', async () => {
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];

    await Promise.all(
      Array.from({ length: 5 }, async (_, index) => {
        const release = await lockSnapshot(snapshot);
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(index);
        await delay(15);
        active -= 1;
        await release();
      }),
    );

    expect(maxActive).toBe(1);
    expect(order.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    expect(await readdir(root)).toEqual([]);
  });

  it.each(['ENOTEMPTY', 'EEXIST'])('retries a rename race reported as %s', async (code) => {
    const renameMock = vi.mocked(rename);
    renameMock.mockRejectedValueOnce(Object.assign(new Error('Synthetic rename conflict'), { code }));

    const release = await lockSnapshot(snapshot);
    expect(renameMock).toHaveBeenCalledTimes(2);
    expect(await readdir(root)).toEqual(['state.json.lock']);

    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it('waits until the one-second deadline and removes its staging directory on timeout', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const release = await lockSnapshot(snapshot);
    const holder = await readdir(lock);
    const start = Date.now();
    const retryDelay = vi.mocked(delay);
    retryDelay
      .mockImplementationOnce(() => {
        vi.setSystemTime(start + 999);
        return Promise.resolve();
      })
      .mockImplementationOnce(async () => {
        expect(Date.now() - start).toBe(999);
        expect((await readdir(root)).toSorted()).toEqual([
          expect.stringMatching(/^\.tabane-snapshot-/),
          'state.json.lock',
        ]);
        vi.setSystemTime(start + 1000);
      })
      .mockRejectedValue(new Error('Unexpected retry at or after the deadline'));

    await expect(lockSnapshot(snapshot)).rejects.toThrow('Timed out waiting for snapshot lock');
    expect(retryDelay).toHaveBeenCalledTimes(2);
    expect(Date.now() - start).toBe(1000);
    expect(await readdir(root)).toEqual(['state.json.lock']);
    expect(await readdir(lock)).toEqual(holder);
    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps a stale lock holding a non-token file', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await mkdir(lock, { mode: 0o700 });
    await writeFile(join(lock, 'unexpected'), 'synthetic');
    const past = new Date(Date.now() - 61_000);
    await utimes(lock, past, past);
    vi.mocked(delay).mockImplementationOnce(() => {
      vi.setSystemTime(Date.now() + 1000);
      return Promise.resolve();
    });

    await expect(lockSnapshot(snapshot)).rejects.toThrow('Timed out waiting for snapshot lock');
    expect(await readdir(lock)).toEqual(['unexpected']);
    expect(await readdir(root)).toEqual(['state.json.lock']);
  });
});
