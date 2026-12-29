import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_WORK_RESULTS_BYTES } from '../src/core/work-results.ts';
import { MAX_WORK_FILES, readWorkFiles } from '../src/storage/work-files.ts';

vi.mock('node:fs/promises', { spy: true });

const document = JSON.stringify({
  schema: 'tabane-work-results/v1',
  generatedAt: '2026-12-03T11:00:00Z',
  days: 7,
  projects: [],
});

// The test stores the plaintext as the "ciphertext"; decryption is the identity.
const decrypt = (bytes: Uint8Array) => Promise.resolve(Buffer.from(bytes).toString('utf8'));

describe('readWorkFiles read limits', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tabane-work-budget-'));
    await mkdir(join(root, 'work'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('counts only valid filenames against the environment limit', async () => {
    for (let i = 0; i < MAX_WORK_FILES; i++) {
      await writeFile(join(root, 'work', `!${i}.json.age`), document);
    }
    await writeEnvs(1);
    const result = await readWorkFiles(root, process.platform, decrypt);
    expect(result.snapshots).toHaveLength(1);
    expect(result.problems).toHaveLength(1);
  });

  async function writeEnvs(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await writeFile(join(root, 'work', `env${String(i).padStart(3, '0')}.json.age`), document);
    }
  }

  it('reads every file that fits and charges its bytes to the shared budget', async () => {
    await writeEnvs(2);
    const budget = { remainingBytes: 10 * document.length };
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt, budget);
    expect(snapshots.map((s) => s.env)).toEqual(['env000', 'env001']);
    expect(problems).toEqual([]);
    expect(budget.remainingBytes).toBe(8 * document.length);
  });

  it('stops at the total read limit and reports the files left out', async () => {
    await writeEnvs(3);
    const budget = { remainingBytes: Math.floor(1.5 * document.length) };
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt, budget);
    expect(snapshots.map((s) => s.env)).toEqual(['env000']);
    expect(problems).toEqual(['Skipped work results over the total read limit, starting with work/env001.json.age']);
  });

  it.skipIf(process.platform === 'win32')('keeps control characters in filenames out of the problems', async () => {
    await writeFile(join(root, 'work', 'bad\n\u001b[31mname\r.json.age'), document);
    await writeFile(join(root, 'work', '\u0007.json.age'), document);
    await writeEnvs(1);
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt);
    expect(snapshots.map((s) => s.env)).toEqual(['env000']);
    expect(problems).toEqual(['Ignored a work results file with an invalid environment name in work/']);
  });

  it('stops without charging bytes when a file grows before the handle size check', async () => {
    await writeEnvs(2);
    const grown = join(root, 'work', 'env000.json.age');
    vi.mocked(open).mockImplementationOnce(async (path, flags, mode) => {
      await writeFile(grown, document.padEnd(4 * document.length, ' '));
      return open(path, flags, mode);
    });
    const budget = { remainingBytes: Math.floor(1.5 * document.length) };
    const decryptFile = vi.fn(decrypt);
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decryptFile, budget);
    expect(snapshots).toEqual([]);
    expect(problems).toEqual(['Skipped work results over the total read limit, starting with work/env000.json.age']);
    expect(decryptFile).not.toHaveBeenCalled();
    expect(budget.remainingBytes).toBe(Math.floor(1.5 * document.length));
  });

  it('charges reads up to the budget and stops when a file grows after handle stat', async () => {
    await writeEnvs(2);
    const path = join(root, 'work', 'env000.json.age');
    const handle = await open(path, 'r');
    vi.mocked(open).mockResolvedValueOnce(handle);
    const read = vi.spyOn(handle, 'read');
    const initial = await handle.stat();
    vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
      await writeFile(path, document.padEnd(20_000, ' '));
      return initial;
    });
    const budget = { remainingBytes: 5000 };
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt, budget);
    // Only the one-byte growth probe can go beyond the 5000-byte budget.
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, expect.any(Buffer), 0, 4096, null);
    expect(read).toHaveBeenNthCalledWith(2, expect.any(Buffer), 0, 905, null);
    expect(budget.remainingBytes).toBe(0);
    expect(snapshots).toEqual([]);
    expect(problems).toEqual(['Skipped work results over the total read limit, starting with work/env000.json.age']);
  });

  it('continues after a file exceeds only the ciphertext limit', async () => {
    await writeEnvs(2);
    await writeFile(join(root, 'work', 'env000.json.age'), Buffer.alloc(MAX_WORK_RESULTS_BYTES + 64 * 1024 + 1));
    const budget = { remainingBytes: 2 * MAX_WORK_RESULTS_BYTES };
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt, budget);
    expect(snapshots.map((s) => s.env)).toEqual(['env001']);
    expect(problems).toEqual(['Cannot read or validate work results: work/env000.json.age']);
    expect(budget.remainingBytes).toBe(2 * MAX_WORK_RESULTS_BYTES - document.length);
  });

  it(`reads at most ${MAX_WORK_FILES} environments`, async () => {
    await writeEnvs(MAX_WORK_FILES + 2);
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt);
    expect(snapshots).toHaveLength(MAX_WORK_FILES);
    expect(problems).toEqual([
      `Skipped work results beyond the limit of ${MAX_WORK_FILES} environments, starting with work/env064.json.age`,
    ]);
  });
});
