import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decrypt, encrypt, generateKeyPair } from '../crypto/age.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { serializeMonth } from '../core/ledger/serialize.ts';
import {
  envDir,
  listEnvs,
  listMonthFiles,
  MAX_FILE_BYTES,
  readMonthFile,
  ReadLimitError,
  writeMonths,
} from './month-files.ts';

const month: LedgerMonth = {
  version: 1,
  env: 'machine-a',
  month: '2026-12',
  updatedAt: '2026-12-03T00:00:00Z',
  days: {},
  limits: {},
};

describe('month files', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tabane-month-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const options = { months: { '2026-12': month }, changed: ['2026-12'], recipients: null };

  it.skipIf(process.platform === 'win32').each(['data', 'env'])(
    'rejects a symlinked %s directory on writes and direct reads',
    async (component) => {
      const outside = join(root, 'outside');
      await mkdir(join(outside, month.env), { recursive: true });
      await writeFile(join(outside, month.env, '2026-12.json'), serializeMonth(month));
      if (component === 'data') await symlink(outside, join(root, 'data'));
      else {
        await mkdir(join(root, 'data'));
        await symlink(join(outside, month.env), envDir(root, month.env));
      }
      await expect(writeMonths(root, month.env, options)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
      await expect(listMonthFiles(root, month.env)).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
      await expect(
        readMonthFile(
          { env: month.env, month: month.month, path: join(envDir(root, month.env), '2026-12.json'), encrypted: false },
          [],
          { decrypt },
        ),
      ).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
      if (component === 'data') await expect(listEnvs(root)).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
      else expect(await listEnvs(root)).toEqual([]);
      expect(await readFile(join(outside, month.env, '2026-12.json'), 'utf8')).toBe(serializeMonth(month));
      expect(await readdir(join(outside, month.env))).toEqual(['2026-12.json']);
    },
  );

  it.each(['data', 'env'])('refuses a regular file in place of the %s directory', async (component) => {
    const path = component === 'data' ? join(root, 'data') : envDir(root, month.env);
    if (component === 'env') await mkdir(join(root, 'data'));
    await writeFile(path, 'synthetic');
    await expect(writeMonths(root, month.env, options)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    await expect(listMonthFiles(root, month.env)).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    expect(await readFile(path, 'utf8')).toBe('synthetic');
  });

  it.skipIf(process.platform === 'win32')(
    'creates missing data and env directories with private permissions',
    async () => {
      await writeMonths(join(root, 'missing'), month.env, options);
      for (const path of [join(root, 'missing', 'data'), envDir(join(root, 'missing'), month.env)]) {
        expect((await stat(path)).mode & 0o777).toBe(0o700);
      }
    },
  );

  it('round trips canonical plaintext only when explicitly disabled', async () => {
    const paths = await writeMonths(root, month.env, options);
    expect(await readFile(paths[0]!, 'utf8')).toBe(serializeMonth(month));
    const files = await listMonthFiles(root, month.env);
    expect(await readMonthFile(files[0]!, [], { decrypt })).toEqual(month);
    if (process.platform !== 'win32') expect((await stat(paths[0]!)).mode & 0o777).toBe(0o600);
    expect(await readdir(envDir(root, month.env))).toEqual(['2026-12.json']);
  });

  it('omits workspace labels when exporting an encrypted month to plaintext', async () => {
    const labelled = { ...month, workspaces: { '2026-12-03': { 'Synthetic workspace': { claude: 15 } } } };
    const labelledOptions = { ...options, months: { '2026-12': labelled } };
    const pair = await generateKeyPair();
    await writeMonths(root, month.env, { ...labelledOptions, recipients: [pair.recipient], encrypt });
    const [encrypted] = await listMonthFiles(root, month.env);
    const restored = await readMonthFile(encrypted!, [pair.identity], { decrypt });
    expect(restored).toEqual(labelled);
    const [plain] = await writeMonths(root, month.env, { ...options, months: { '2026-12': restored } });
    expect(await readFile(plain!, 'utf8')).toBe(serializeMonth(month));
  });

  it('round trips encrypted data and removes stale files in both directions', async () => {
    const pair = await generateKeyPair();
    await writeMonths(root, month.env, options);
    await writeMonths(root, month.env, { ...options, recipients: [pair.recipient], encrypt });
    expect(await readdir(envDir(root, month.env))).toEqual(['2026-12.json.age']);
    const files = await listMonthFiles(root, month.env);
    expect(await readMonthFile(files[0]!, [pair.identity], { decrypt })).toEqual(month);
    await expect(readMonthFile(files[0]!, [], { decrypt })).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    await writeMonths(root, month.env, options);
    expect(await readdir(envDir(root, month.env))).toEqual(['2026-12.json']);
  });

  it.each([{ ...month, env: 'machine-b' }, { ...month, month: '2026-11' }, { secret: 'synthetic-private-content' }])(
    'rejects a ledger that does not match its path or schema',
    async (content) => {
      await writeMonths(root, month.env, options);
      const [file] = await listMonthFiles(root, month.env);
      await writeFile(file!.path, JSON.stringify(content));
      await expect(readMonthFile(file!, [], { decrypt })).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
      await expect(readMonthFile(file!, [], { decrypt })).rejects.not.toThrow('synthetic-private-content');
    },
  );

  it('charges a shared read budget with every file read, including unreadable ones', async () => {
    await writeMonths(root, month.env, options);
    const [file] = await listMonthFiles(root, month.env);
    const size = (await stat(file!.path)).size;
    const budget = { remainingBytes: size * 2 + 1 };
    expect(await readMonthFile(file!, [], { decrypt }, budget)).toEqual(month);
    expect(budget.remainingBytes).toBe(size + 1);
    await writeFile(file!.path, 'x'.repeat(size));
    await expect(readMonthFile(file!, [], { decrypt }, budget)).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    expect(budget.remainingBytes).toBe(1);
  });

  it('refuses a file larger than the remaining read budget without charging it', async () => {
    await writeMonths(root, month.env, options);
    const [file] = await listMonthFiles(root, month.env);
    const size = (await stat(file!.path)).size;
    const budget = { remainingBytes: size - 1 };
    const read = readMonthFile(file!, [], { decrypt }, budget);
    await expect(read).rejects.toBeInstanceOf(ReadLimitError);
    await expect(read).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    expect(budget.remainingBytes).toBe(size - 1);
  });

  it('rejects malformed JSON, missing and oversized files with safe errors', async () => {
    await writeMonths(root, month.env, options);
    const [file] = await listMonthFiles(root, month.env);
    await writeFile(file!.path, 'synthetic-private-content');
    await expect(readMonthFile(file!, [], { decrypt })).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    await truncate(file!.path, MAX_FILE_BYTES + 1);
    await expect(readMonthFile(file!, [], { decrypt })).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    await rm(file!.path);
    await expect(readMonthFile(file!, [], { decrypt })).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
  });

  it('lists only valid env folders and regular month files in sorted order', async () => {
    expect(await listEnvs(root)).toEqual([]);
    expect(await listMonthFiles(root, month.env)).toEqual([]);
    await writeMonths(root, month.env, options);
    await mkdir(join(root, 'data', 'machine-b'));
    await mkdir(join(root, 'data', 'invalid env'));
    await writeFile(join(root, 'data', 'file'), '');
    await writeFile(join(envDir(root, month.env), '2026-13.json'), '');
    await writeFile(join(envDir(root, month.env), '.tabane-synthetic.tmp'), '');
    await mkdir(join(envDir(root, month.env), '2026-11.json'));
    expect(await listEnvs(root)).toEqual(['machine-a', 'machine-b']);
    expect((await listMonthFiles(root, month.env)).map((file) => file.month)).toEqual(['2026-12']);
    expect(() => envDir(root, '../outside')).toThrow();
  });

  it('prefers encrypted months and exposes duplicate plaintext paths without reading them', async () => {
    await writeMonths(root, month.env, options);
    const dir = envDir(root, month.env);
    await writeFile(join(dir, '2026-12.json.age'), 'synthetic-encrypted');
    await writeFile(join(dir, '2026-11.json'), 'synthetic-history');
    expect(await listMonthFiles(root, month.env)).toEqual([
      { env: month.env, month: '2026-11', path: join(dir, '2026-11.json'), encrypted: false },
      {
        env: month.env,
        month: '2026-12',
        path: join(dir, '2026-12.json.age'),
        encrypted: true,
        duplicates: [join(dir, '2026-12.json')],
      },
    ]);
  });

  it('omits contents, paths and key material from JSON, schema and decrypt errors', async () => {
    const pair = await generateKeyPair();
    const contents = 'synthetic-private-content';
    const assertSafe = async (action: Promise<unknown>): Promise<void> => {
      const error: unknown = await action.catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'LEDGER_UNREADABLE', message: 'Cannot read ledger month' });
      expect(error).not.toHaveProperty('cause');
      expect(String(error)).not.toContain(contents);
      expect(String(error)).not.toContain(root);
      expect(String(error)).not.toContain(pair.identity);
      expect(String(error)).not.toContain(pair.recipient);
    };
    await writeMonths(root, month.env, options);
    const [plain] = await listMonthFiles(root, month.env);
    for (const text of [contents, JSON.stringify({ secret: contents })]) {
      await writeFile(plain!.path, text);
      await assertSafe(readMonthFile(plain!, [pair.identity], { decrypt }));
    }
    await writeMonths(root, month.env, { ...options, recipients: [pair.recipient], encrypt });
    const [encrypted] = await listMonthFiles(root, month.env);
    await assertSafe(
      readMonthFile(encrypted!, [pair.identity], {
        decrypt: () => Promise.reject(new Error(`${contents} ${root} ${pair.identity} ${pair.recipient}`)),
      }),
    );
    const failure: unknown = await writeMonths(root, month.env, {
      ...options,
      recipients: [pair.recipient],
      encrypt: () => Promise.reject(new Error(`${contents} ${root} ${pair.identity} ${pair.recipient}`)),
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'STORAGE_FAILED', message: 'Cannot write ledger months' });
    expect(failure).not.toHaveProperty('cause');
    for (const secret of [contents, root, pair.identity, pair.recipient]) expect(String(failure)).not.toContain(secret);
  });

  it('rejects mismatched writes and unsafe month paths', async () => {
    await expect(writeMonths(root, 'machine-b', options)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    await expect(writeMonths(root, month.env, { ...options, changed: ['../outside'] })).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    await expect(writeMonths(root, month.env, { ...options, recipients: [], encrypt })).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
  });

  it('rejects invalid limits before replacing an existing month', async () => {
    await writeMonths(root, month.env, options);
    const invalid = {
      ...month,
      limits: {
        '2026-12-03': {
          codex: [{ name: '5h', usedPercent: 50, resetsAt: 'tomorrow', observedAt: month.updatedAt }],
        },
      },
    };
    await expect(writeMonths(root, month.env, { ...options, months: { '2026-12': invalid } })).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    const [file] = await listMonthFiles(root, month.env);
    await expect(readMonthFile(file!, [], { decrypt })).resolves.toEqual(month);
  });

  it('validates every changed month before writing the batch', async () => {
    const usage = { input: 1, cachedInput: 0, cacheWrite: 0, output: 0, events: 1, costUsd: null };
    const invalid: LedgerMonth = {
      ...month,
      month: '2026-11',
      days: {
        '2026-11-30': { codex: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`m-${i}`, usage])) },
      },
    };
    await expect(
      writeMonths(root, month.env, {
        ...options,
        months: { ...options.months, '2026-11': invalid },
        changed: ['2026-12', '2026-11'],
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(await readdir(root)).toEqual([]);
  });

  it('cleans the temporary file if the final rename fails', async () => {
    await mkdir(join(envDir(root, month.env), '2026-12.json'), { recursive: true });
    await expect(writeMonths(root, month.env, options)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(await readdir(envDir(root, month.env))).toEqual(['2026-12.json']);
  });
});
