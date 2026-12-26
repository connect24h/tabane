import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_WORK_FILES, readWorkFiles } from '../src/storage/work-files.ts';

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

  it(`reads at most ${MAX_WORK_FILES} environments`, async () => {
    await writeEnvs(MAX_WORK_FILES + 2);
    const { snapshots, problems } = await readWorkFiles(root, process.platform, decrypt);
    expect(snapshots).toHaveLength(MAX_WORK_FILES);
    expect(problems).toEqual([
      `Skipped work results beyond the limit of ${MAX_WORK_FILES} environments, starting with work/env064.json.age`,
    ]);
  });
});
