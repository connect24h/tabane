import { execFile } from 'node:child_process';
import type * as fsPromises from 'node:fs/promises';
import { lstat, mkdir, mkdtemp, open, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabaneError } from '../../core/errors.ts';
import { parseDeclarativeSource, loadDeclarativeSource, type DeclarativeSourceDefinition } from './definition.ts';
import { compilePathPattern, findMatchingFiles } from './path-pattern.ts';
import { createDeclarativeSource, testDeclarativeSource } from './reader.ts';
import { csvRecords, parseCsv, pick, recordToEvent, scanCsv } from './records.ts';

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, open: vi.fn(fs.open) };
});

const SINCE = new Date('2026-12-01T00:00:00Z');
const NOW = new Date('2026-12-03T12:00:00Z');
const time = { since: SINCE, now: NOW, timeZone: 'UTC' };
const signal = new AbortController().signal;
const BOM = '\uFEFF';

function definition(patch: Record<string, unknown> = {}): DeclarativeSourceDefinition {
  return parseDeclarativeSource({
    id: 'my-tool',
    path: '/logs/*.jsonl',
    format: 'jsonl',
    fields: {
      time: 'ts',
      model: 'model',
      input: 'usage.in',
      cachedInput: 'usage.cached',
      output: 'usage.out',
      cost: 'usage.cost',
    },
    ...patch,
  });
}

describe('parseDeclarativeSource', () => {
  it('fills defaults', () => {
    const def = definition();
    expect(def.fields.timeFormat).toBe('iso');
    expect(def.fields.inputIncludesCached).toBe(false);
  });

  it.each(['claude', 'codex', 'agy', 'grok', 'openrouter'])('rejects the reserved id %s', (id) => {
    expect(() => definition({ id })).toThrow(/id: is reserved/);
  });

  it.each([
    ['an unknown format', { format: 'xml' }, 'format'],
    ['records outside json', { records: 'data' }, 'records'],
    ['no usage fields', { fields: { time: 'ts' } }, 'needs at least one'],
    ['a prototype field path', { fields: { time: '__proto__.x', input: 'a' } }, 'prototype'],
    ['a field path with brackets', { fields: { time: 'a[0]', input: 'a' } }, 'dotted field path'],
    ['unknown keys (no code hooks)', { transform: 'return 1' }, 'transform'],
  ])('rejects %s', (_name, patch, expected) => {
    expect(() => definition(patch)).toThrow(TabaneError);
    expect(() => definition(patch)).toThrow(expected);
  });
});

describe('records', () => {
  it('picks dotted paths through own properties only', () => {
    expect(pick({ a: { b: 3 } }, 'a.b')).toBe(3);
    expect(pick({ a: {} }, 'a.toString')).toBeUndefined();
    expect(pick({ 'a.b': 1 }, 'a.b', true)).toBe(1);
  });

  it('maps a record to an event', () => {
    const event = recordToEvent(
      definition({ fields: { ...definition().fields, inputIncludesCached: true } }),
      { ts: '2026-12-02T10:00:00Z', model: 'tool-large', usage: { in: '120', cached: 20, out: 7.6, cost: 0.25 } },
      time,
    );
    expect(event).toEqual({
      at: new Date('2026-12-02T10:00:00Z'),
      model: 'tool-large',
      tokens: { input: 100, cachedInput: 20, cacheWrite: 0, output: 8 },
      costUsd: 0.25,
    });
  });

  it('reports why a record was skipped', () => {
    const def = definition();
    expect(recordToEvent(def, { ts: 'not a time', usage: { in: 1 } }, time)).toBe('no-time');
    expect(recordToEvent(def, { ts: '2026-11-01T00:00:00Z', usage: { in: 1 } }, time)).toBe('before-since');
    expect(recordToEvent(def, { ts: '2026-12-02T00:00:00Z', usage: { in: 0 } }, time)).toBe('no-usage');
  });

  it.each([{ in: -5 }, { cached: -1 }, { write: false }, { out: '1,234' }, { cost: '$0.50' }, { cost: -1 }])(
    'rejects the whole record for invalid usage %j',
    (usage) => {
      const def = definition({ fields: { ...definition().fields, cacheWrite: 'usage.write' } });
      expect(recordToEvent(def, { ts: '2026-12-02T00:00:00Z', usage: { in: 3, ...usage } }, time)).toBe(
        'invalid-usage',
      );
    },
  );

  it('accepts numeric strings alongside null and missing fields', () => {
    const usage = { in: null, out: '12', cost: '0.50' };
    expect(recordToEvent(definition(), { ts: '2026-12-02T00:00:00Z', usage }, time)).toMatchObject({
      tokens: { input: 0, cachedInput: 0, cacheWrite: 0, output: 12 },
      costUsd: 0.5,
    });
  });

  it('skips invalid usage before the window but counts it at the boundary or with an invalid time', () => {
    const def = definition();
    const usage = { in: '1,234', out: 7 };
    expect(recordToEvent(def, { ts: '2026-11-30T23:59:59Z', usage }, time)).toBe('before-since');
    expect(recordToEvent(def, { ts: SINCE.toISOString(), usage }, time)).toBe('invalid-usage');
    expect(recordToEvent(def, { ts: '1999-12-31T23:59:59Z', usage }, time)).toBe('invalid-usage');
  });

  it('parses epoch times', () => {
    const at = new Date('2026-12-02T10:00:00Z');
    const def = definition();
    const seconds = { ...def, fields: { ...def.fields, timeFormat: 'epoch-s' as const } };
    const millis = { ...def, fields: { ...def.fields, timeFormat: 'epoch-ms' as const } };
    expect(recordToEvent(seconds, { ts: at.getTime() / 1000, usage: { out: 1 } }, time)).toMatchObject({ at });
    expect(recordToEvent(millis, { ts: String(at.getTime()), usage: { out: 1 } }, time)).toMatchObject({ at });
  });

  describe.each([
    ['UTC', 0],
    ['Asia/Tokyo', -540],
    ['America/Los_Angeles', 480],
  ])('with the process in %s', (processZone, offsetMinutes) => {
    beforeEach(() => {
      vi.stubEnv('TZ', processZone);
      // Guards against a test pool in which changing TZ has no effect.
      expect(new Date('2026-12-02T00:00:00Z').getTimezoneOffset()).toBe(offsetMinutes);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const timeOf = (ts: string, timeZone: string): string => {
      const window = { since: new Date('2026-01-01T00:00:00Z'), now: NOW, timeZone };
      const event = recordToEvent(definition(), { ts, usage: { in: 1 } }, window);
      return typeof event === 'string' ? event : event.at.toISOString();
    };

    it.each([
      ['2026-12-02T10:00:00', 'Asia/Tokyo', '2026-12-02T01:00:00.000Z'],
      ['2026-12-02 10:00:00', 'Asia/Tokyo', '2026-12-02T01:00:00.000Z'],
      ['2026-12-02t10:00', 'Asia/Tokyo', '2026-12-02T01:00:00.000Z'],
      ['2026-12-02  9:05', 'Asia/Tokyo', '2026-12-02T00:05:00.000Z'],
      ['2026-12-02 10:00 PM', 'Asia/Tokyo', '2026-12-02T13:00:00.000Z'],
      ['2026-12-02T10:00:00.123456', 'Asia/Kolkata', '2026-12-02T04:30:00.123Z'],
      // The first and last moments of a ledger day
      ['2026-12-02T00:00:00', 'America/Los_Angeles', '2026-12-02T08:00:00.000Z'],
      ['2026-12-02T23:59:59.999', 'America/Los_Angeles', '2026-12-03T07:59:59.999Z'],
      ['2026-12-01T24:00:00', 'America/Los_Angeles', '2026-12-02T08:00:00.000Z'],
      ['2026-12-02', 'America/Los_Angeles', '2026-12-02T08:00:00.000Z'],
      ['2026-12-02 ', 'Asia/Tokyo', '2026-12-01T15:00:00.000Z'],
      // Skipped and repeated by DST changes in the ledger zone
      ['2026-03-08T02:30:00', 'America/Los_Angeles', '2026-03-08T10:30:00.000Z'],
      ['2026-11-01T01:30:00', 'America/Los_Angeles', '2026-11-01T08:30:00.000Z'],
    ])('reads %j in the ledger zone %s', (ts, timeZone, expected) => {
      expect(timeOf(ts, timeZone)).toBe(expected);
    });

    it.each([
      ['2026-12-02T10:00:00Z', '2026-12-02T10:00:00.000Z'],
      ['2026-12-02T10:00Z', '2026-12-02T10:00:00.000Z'],
      ['2026-12-02T10:00:00+09:00', '2026-12-02T01:00:00.000Z'],
      ['2026-12-02T10:00:00+0900', '2026-12-02T01:00:00.000Z'],
      ['2026-12-02 10:00:00 -0500', '2026-12-02T15:00:00.000Z'],
      ['2026-12-02 10:00:00 UTC', '2026-12-02T10:00:00.000Z'],
      ['2026-12-02 10:00 EST', '2026-12-02T15:00:00.000Z'],
      ['Wed, 02 Dec 2026 10:00:00 GMT', '2026-12-02T10:00:00.000Z'],
    ])('keeps the offset of %j', (ts, expected) => {
      expect(timeOf(ts, 'America/Los_Angeles')).toBe(expected);
    });

    it.each(['2026-02-30T10:00:00', '2026-02-30', '2026-12-02T25:00:00', '2026-12-02T10:00:00 '])(
      'still rejects %j',
      (ts) => {
        expect(timeOf(ts, 'Asia/Tokyo')).toBe('no-time');
      },
    );

    it.each(['2026/12/02 10:00:00', 'Dec 2, 2026 10:00'])('reads the non-ISO value %j as before', (ts) => {
      expect(timeOf(ts, 'Asia/Kolkata')).toBe(new Date(2026, 11, 2, 10).toISOString());
    });
  });

  it('falls back to the source id for missing or unusual model names', () => {
    const def = definition();
    const free = recordToEvent(
      def,
      { ts: '2026-12-02T00:00:00Z', model: 'a free text sentence', usage: { in: 1 } },
      time,
    );
    expect(typeof free === 'object' && free.model).toBe('my-tool');
    const proto = recordToEvent(def, { ts: '2026-12-02T00:00:00Z', model: '__proto__', usage: { in: 1 } }, time);
    expect(typeof proto === 'object' && proto.model).toBe('my-tool');
  });

  it('parses CSV with quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
    const [row] = csvRecords('__proto__,n\nx,1\n');
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(row, '__proto__')?.value).toBe('x');
  });

  it.each([
    ['in the middle of a field', 'a,b\n5" x,1\ny,2\n', ['5" x', '1']],
    ['at the end of a field', 'a,b\n5",1\ny,2\n', ['5"', '1']],
    ['paired inside a field', 'a,b\n5 "x" z,1\ny,2\n', ['5 "x" z', '1']],
    ['after leading space', 'a,b\n "x",1\ny,2\n', [' "x"', '1']],
    ['after a closed quoted field', 'a,b\n"5"" x"y"z,1\ny,2\n', ['5" xy"z', '1']],
  ])('keeps a quote %s as a literal character', (_name, text, expected) => {
    expect(scanCsv(text)).toEqual({ rows: [['a', 'b'], expected, ['y', '2']], unclosedQuote: false });
  });

  it('opens a quoted field at the start of any field', () => {
    expect(parseCsv('"a","b\nc"\r\n"",""""\n"x,y",2')).toEqual([
      ['a', 'b\nc'],
      ['', '"'],
      ['x,y', '2'],
    ]);
  });

  it('produces events for the rows after a stray quote', () => {
    const def = definition({ format: 'csv', fields: { time: 't', model: 'model', input: 'n' } });
    const records = csvRecords('t,model,n\n2026-12-01T00:00:00Z,5" panel,10\n2026-12-02T00:00:00Z,x,20\n');
    expect(records).toEqual([
      { t: '2026-12-01T00:00:00Z', model: '5" panel', n: '10' },
      { t: '2026-12-02T00:00:00Z', model: 'x', n: '20' },
    ]);
    const events = records.map((record) => recordToEvent(def, record, time));
    expect(events).toMatchObject([
      { at: new Date('2026-12-01T00:00:00Z'), model: 'my-tool', tokens: { input: 10 } },
      { at: new Date('2026-12-02T00:00:00Z'), model: 'x', tokens: { input: 20 } },
    ]);
  });

  it.each([
    [
      'in a data row',
      'a,b\nx,1\ny,"2\nz,3\n',
      [
        ['a', 'b'],
        ['x', '1'],
      ],
    ],
    [
      'at the very end',
      'a,b\nx,1\ny,"',
      [
        ['a', 'b'],
        ['x', '1'],
      ],
    ],
    ['in the header', '"a,b\nx,1\n', []],
  ])('reports a quoted field left open %s and leaves out its row', (_name, text, rows) => {
    expect(scanCsv(text)).toEqual({ rows, unclosedQuote: true });
    expect(parseCsv(text)).toEqual(rows);
    expect(csvRecords(text)).toHaveLength(Math.max(0, rows.length - 1));
  });
});

describe('compilePathPattern', () => {
  const home = join(tmpdir(), 'synthetic-home');
  const logs = join(tmpdir(), 'synthetic-logs');

  it('splits a literal base from the wildcard part', () => {
    const pattern = compilePathPattern(join(logs, '**', '*.jsonl'), home);
    expect(pattern.base).toBe(logs);
    expect(pattern.recursive).toBe(true);
    expect(pattern.matches('a.jsonl')).toBe(true);
    expect(pattern.matches('x/y/a.jsonl')).toBe(true);
    expect(pattern.matches('x/a.json')).toBe(false);
    const nested = compilePathPattern(join(logs, '**', 'part?', '**', '*.jsonl'), home);
    expect(nested.matches('part1/events.jsonl')).toBe(true);
    expect(nested.matches('a/part2/a/b/events.jsonl')).toBe(true);
    expect(nested.matches('a/part23/a/b/events.jsonl')).toBe(false);
  });

  it('supports ? and single-level *', () => {
    const pattern = compilePathPattern(join(logs, 'log-?.csv'), home);
    expect(pattern.recursive).toBe(false);
    expect(pattern.matches('log-1.csv')).toBe(true);
    expect(pattern.matches('log-12.csv')).toBe(false);
    expect(compilePathPattern(join(logs, '*', 'u.json'), home).matches('a/b/u.json')).toBe(false);
  });

  it('rejects a long mismatch with 21 stars in under 100 ms', async () => {
    const moduleUrl = new URL('./path-pattern.ts', import.meta.url).href;
    const script = `
      import { compilePathPattern } from ${JSON.stringify(moduleUrl)};
      import { join } from 'node:path';
      import { tmpdir } from 'node:os';
      const pattern = compilePathPattern(join(tmpdir(), '*a'.repeat(21) + 'b'), tmpdir());
      const name = 'a'.repeat(2000) + 'c';
      const start = performance.now();
      const matched = pattern.matches(name);
      process.stdout.write(matched + '\\n' + (performance.now() - start));
    `;
    // Run in a killable process so a regression cannot block the test runner.
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '--eval', script],
      { timeout: 2500 },
    );
    const [matched, elapsed] = stdout.split('\n');
    expect(matched).toBe('false');
    expect(Number(elapsed)).toBeLessThan(100);
  });

  it('treats a trailing ** as every file below', () => {
    expect(compilePathPattern(join(logs, '**'), home).matches('a/b/c.txt')).toBe(true);
  });

  it('matches a literal file and escapes regex characters', () => {
    const pattern = compilePathPattern(join(logs, 'usage(1).json'), home);
    expect(pattern.base).toBe(logs);
    expect(pattern.matches('usage(1).json')).toBe(true);
    expect(pattern.matches('usage1.json')).toBe(false);
  });

  it('expands ~/ and rejects relative patterns', () => {
    expect(compilePathPattern('~/x/*.jsonl', home).base).toBe(join(home, 'x'));
    expect(() => compilePathPattern('logs/*.jsonl', home)).toThrow(TabaneError);
  });

  it.each([
    ['D:/**/*.jsonl', 'D:\\'],
    ['//synthetic/share/**/*.jsonl', '\\\\synthetic\\share\\'],
    [String.raw`~\logs\**\*.jsonl`, 'C:\\synthetic-home\\logs'],
  ])('preserves the Windows base for %s', (input, base) => {
    const pattern = compilePathPattern(input, 'C:\\synthetic-home', 'win32');
    expect(pattern.base).toBe(base);
    expect(pattern.matches('events.jsonl')).toBe(true);
    expect(pattern.matches('nested\\events.jsonl')).toBe(true);
    expect(pattern.matches('nested\\events.json')).toBe(false);
  });
});

describe('reading files', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tabane-declarative-'));
  });
  afterEach(async () => {
    vi.mocked(open).mockReset();
    await rm(dir, { recursive: true, force: true });
  });

  const line = (ts: string, input: number, model = 'tool-small'): string =>
    JSON.stringify({ ts, model, usage: { in: input, out: 1 } });

  it('reads JSON Lines files below the base, skipping broken lines', async () => {
    await mkdir(join(dir, 'a', 'b'), { recursive: true });
    await writeFile(
      join(dir, 'a', 'b', 'one.jsonl'),
      [line('2026-12-02T01:00:00Z', 10), '{broken', '', line('2026-11-02T01:00:00Z', 5)].join('\n'),
    );
    await writeFile(join(dir, 'a', 'two.jsonl'), line('2026-12-02T02:00:00Z', 20) + '\n');
    await writeFile(join(dir, 'a', 'ignored.txt'), line('2026-12-02T02:00:00Z', 99));

    const source = createDeclarativeSource(definition({ path: join(dir, '**', '*.jsonl') }), {
      homeDir: dir,
      timeZone: 'UTC',
    });
    const reading = await source.read({ since: SINCE, now: NOW, signal });
    expect(source.id).toBe('my-tool');
    expect(reading.events.map((event) => event.tokens.input)).toEqual([10, 20]);

    const result = await testDeclarativeSource(definition({ path: join(dir, '**', '*.jsonl') }), time, {
      homeDir: dir,
      timeZone: 'UTC',
      sampleSize: 1,
    });
    expect(result.stats).toEqual({
      filesMatched: 2,
      filesRead: 2,
      filesTooLarge: 0,
      records: 3,
      unparseable: 1,
      events: 2,
      skipped: { 'no-time': 0, 'before-since': 1, 'no-usage': 0, 'invalid-usage': 0 },
    });
    expect(result.sample).toHaveLength(1);
  });

  it('skips a valid JSONL row over the byte limit and resumes on the next line', async () => {
    const path = join(dir, 'usage.jsonl');
    const ts = '2026-12-02T01:00:00Z';
    const oversized = line(ts, 2, '界'.repeat(12 * 1024 * 1024));
    await writeFile(path, [line(ts, 1), oversized, line(ts, 3)].join('\n'));
    const { stats, sample } = await testDeclarativeSource(definition({ path }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect(sample.map((event) => event.tokens.input)).toEqual([1, 3]);
    expect(stats).toMatchObject({ records: 2, unparseable: 0 });
    // Writing and scanning a 36 MB line exceeds the default 5 s on a machine busy with other workers.
  }, 30_000);

  it('destroys the JSONL stream and closes its handle on mid-read abort', async () => {
    const path = join(dir, 'usage.jsonl');
    await writeFile(path, (line('2026-12-02T01:00:00Z', 1) + '\n').repeat(4096));
    const controller = new AbortController();
    const handle = await open(path, 'r');
    vi.mocked(open).mockResolvedValueOnce(handle);
    const createStream = handle.createReadStream.bind(handle);
    const stream = vi.spyOn(handle, 'createReadStream').mockImplementationOnce((options) => {
      const input = createStream(options);
      input.once('data', () => {
        controller.abort();
      });
      return input;
    });
    const source = createDeclarativeSource(definition({ path }), { homeDir: dir, timeZone: 'UTC' });
    await expect(source.read({ ...time, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(stream.mock.results[0]?.value).toMatchObject({ destroyed: true });
    expect(handle.fd).toBe(-1);
  });

  it.each(['json', 'csv'])('rejects a %s file swapped for a symlink after discovery', async (format) => {
    const path = join(dir, 'usage.' + format);
    const target = join(dir, 'target');
    await writeFile(path, '');
    await writeFile(target, format === 'json' ? '[]' : 'ts,usage.in\n');
    const fs = await vi.importActual<typeof fsPromises>('node:fs/promises');
    vi.mocked(open).mockImplementationOnce(async (file, flags) => {
      await rm(path);
      await symlink(target, path);
      return fs.open(file, flags);
    });
    const { stats } = await testDeclarativeSource(definition({ format, path }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    expect(stats).toMatchObject({ filesRead: 1, unparseable: 1, records: 0 });
  });

  it.each(['json', 'csv'])('rejects %s growth beyond the cap after the handle stat', async (format) => {
    const path = join(dir, 'usage.' + format);
    await writeFile(path, format === 'json' ? '[]' : 'ts,usage.in\n');
    const handle = await open(path, 'r');
    vi.mocked(open).mockResolvedValueOnce(handle);
    const stat = handle.stat.bind(handle);
    const reads = vi.spyOn(handle, 'read');
    vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
      const info = await stat();
      await truncate(path, 64 * 1024 * 1024 + 1);
      return info;
    });
    const { stats } = await testDeclarativeSource(definition({ format, path }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect(stats).toMatchObject({ filesRead: 1, unparseable: 1, records: 0 });
    // The reader must stop at the extra byte, before an EOF read or a parse failure.
    expect(reads.mock.settledResults.at(-1)).toMatchObject({ type: 'fulfilled', value: { bytesRead: 1 } });
    expect(handle.fd).toBe(-1);
  });

  it.each(['json', 'csv', 'definition'])('propagates cancellation during %s handle cleanup', async (format) => {
    const path = join(dir, 'usage.' + format);
    await writeFile(path, JSON.stringify(definition()));
    const controller = new AbortController();
    const handle = await open(path, 'r');
    vi.mocked(open).mockResolvedValueOnce(handle);
    const close = handle.close.bind(handle);
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close();
      controller.abort();
    });
    const reading =
      format === 'definition'
        ? loadDeclarativeSource(path, controller.signal)
        : testDeclarativeSource(definition({ format, path }), time, {
            homeDir: dir,
            timeZone: 'UTC',
            signal: controller.signal,
          });
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(handle.fd).toBe(-1);
  });

  it('skips files last modified before since', async () => {
    const file = join(dir, 'old.jsonl');
    await writeFile(file, line('2026-12-02T01:00:00Z', 10));
    await utimes(file, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    const result = await testDeclarativeSource(definition({ path: join(dir, '*.jsonl') }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect(result.stats.filesMatched).toBe(1);
    expect(result.stats.filesRead).toBe(0);
  });

  it('counts each invalid CSV record once and omits partial events', async () => {
    const path = join(dir, 'usage.csv');
    const ts = '2026-12-02T01:00:00Z';
    await writeFile(
      path,
      [
        'ts,usage.in,usage.out,usage.cost',
        '2026-11-30T23:59:59Z,"1,234",7,',
        `${ts},"1,234",7,`,
        `${ts},3,,$0.50`,
        `${ts},-1,-2,$0.50`,
        'invalid,-1,4,',
        'invalid,1,,',
        `${ts},,,`,
        `${ts}, ,8,`,
      ].join('\n'),
    );
    const def = definition({ path, format: 'csv' });
    const deps = { homeDir: dir, timeZone: 'UTC' };
    const { stats, sample } = await testDeclarativeSource(def, time, deps);
    expect(stats.skipped).toEqual({ 'invalid-usage': 4, 'no-time': 1, 'no-usage': 1, 'before-since': 1 });
    expect(sample).toEqual([
      {
        at: new Date(ts),
        model: def.id,
        tokens: { input: 0, cachedInput: 0, cacheWrite: 0, output: 8 },
        costUsd: null,
      },
    ]);
    expect(await createDeclarativeSource(def, deps).read({ ...time, signal })).toEqual({
      events: sample,
      droppedEvents: 5,
    });
  });

  it('reports usage rows with invalid timestamps as dropped', async () => {
    const path = join(dir, 'usage.jsonl');
    await writeFile(
      path,
      [
        JSON.stringify({ type: 'session_start' }),
        JSON.stringify({ ts: 'invalid', usage: { in: 0 } }),
        JSON.stringify({ usage: { cost: 0.25 } }),
        line('2026-12-06T00:00:00Z', 10),
        line('2026-11-30T23:59:59Z', 10),
        line('2026-12-02T01:00:00Z', 20),
      ].join('\n'),
    );
    const source = createDeclarativeSource(definition({ path }), { homeDir: dir, timeZone: 'UTC' });
    const reading = await source.read({ since: SINCE, now: NOW, signal });
    expect(reading.events.map((event) => event.tokens.input)).toEqual([20]);
    expect(reading.droppedEvents).toBe(2);
  });

  it('keeps valid events and counts oversized, invalid and missing-array JSON files once each', async () => {
    const large = join(dir, 'large.json');
    await writeFile(large, '');
    await truncate(large, 64 * 1024 * 1024 + 1);
    await writeFile(join(dir, 'broken.json'), '{');
    await writeFile(join(dir, 'missing.json'), '{}');
    await writeFile(join(dir, 'good.json'), `{"data":[${line('2026-12-02T03:00:00Z', 7)}]}`);
    const def = definition({ path: join(dir, '*.json'), format: 'json', records: 'data' });
    const source = createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC' });
    const reading = await source.read({ ...time, signal });
    expect(reading.events.map((event) => event.tokens.input)).toEqual([7]);
    expect(reading).toMatchObject({ unreadableFiles: 3 });
    expect((await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC' })).stats).toMatchObject({
      filesTooLarge: 1,
      filesRead: 3,
      unparseable: 2,
    });
  });

  it.each(['json', 'jsonl', 'csv'])('counts %s read errors but ignores vanished files', async (format) => {
    const path = join(dir, 'usage.' + format);
    await writeFile(path, '');
    const source = createDeclarativeSource(definition({ path, format }), { homeDir: dir, timeZone: 'UTC' });
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    expect(await source.read({ ...time, signal })).toEqual({ events: [], unreadableFiles: 1 });
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    expect(await source.read({ ...time, signal })).toEqual({ events: [] });
  });

  it.each(['', '{"ts":'])('reads JSONL without a file warning for tail %j', async (tail) => {
    const path = join(dir, 'usage.jsonl');
    await writeFile(path, line('2026-12-02T03:00:00Z', 7) + '\n' + tail);
    const reading = await createDeclarativeSource(definition({ path }), { homeDir: dir, timeZone: 'UTC' }).read({
      ...time,
      signal,
    });
    expect(reading.events).toHaveLength(1);
    expect(reading).not.toHaveProperty('unreadableFiles');
  });

  it('reads a JSON document with a records path', async () => {
    await writeFile(
      join(dir, 'usage.json'),
      JSON.stringify({ data: [{ ts: '2026-12-02T03:00:00Z', usage: { in: 3, out: 4 } }, { nothing: true }] }),
    );
    const def = definition({ path: join(dir, 'usage.json'), format: 'json', records: 'data' });
    const { stats, sample } = await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC' });
    expect(sample.map((event) => event.model)).toEqual(['my-tool']);
    expect(stats.skipped).toMatchObject({ 'no-time': 0, 'no-usage': 1 });
  });

  it('counts a JSON document without a record array as unparseable', async () => {
    await writeFile(join(dir, 'usage.json'), JSON.stringify({ data: 'nope' }));
    const def = definition({ path: join(dir, 'usage.json'), format: 'json', records: 'data' });
    expect((await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC' })).stats.unparseable).toBe(1);
  });

  it('reads CSV files by column name', async () => {
    await writeFile(join(dir, 'u.csv'), 'when,usage.in,cost\n2026-12-02T04:00:00Z,7,0.5\n');
    const def = parseDeclarativeSource({
      id: 'csv-tool',
      path: join(dir, '*.csv'),
      format: 'csv',
      fields: { time: 'when', input: 'usage.in', cost: 'cost' },
    });
    const reading = await createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC' }).read({
      since: SINCE,
      now: NOW,
      signal,
    });
    expect(reading.events).toEqual([
      {
        at: new Date('2026-12-02T04:00:00Z'),
        model: 'csv-tool',
        tokens: { input: 7, cachedInput: 0, cacheWrite: 0, output: 0 },
        costUsd: 0.5,
      },
    ]);
  });

  it('reads the CSV rows after a quote in the middle of a field', async () => {
    const path = join(dir, 'usage.csv');
    await writeFile(path, 'ts,model,usage.in\n2026-12-02T01:00:00Z,5" panel,10\n2026-12-02T02:00:00Z,x,20\n');
    const def = definition({ path, format: 'csv' });
    const { stats, sample } = await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC' });
    expect(sample.map((event) => [event.tokens.input, event.model])).toEqual([
      [10, 'my-tool'],
      [20, 'x'],
    ]);
    expect(stats).toMatchObject({ records: 2, events: 2, unparseable: 0 });
    const reading = await createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC' }).read({ ...time, signal });
    expect(reading).not.toHaveProperty('unreadableFiles');
  });

  it('counts a CSV file that ends inside a quoted field as unreadable and keeps the rows before it', async () => {
    const path = join(dir, 'usage.csv');
    await writeFile(path, 'ts,model,usage.in\n2026-12-02T01:00:00Z,x,10\n2026-12-02T02:00:00Z,"y,20\nz,z,30\n');
    const def = definition({ path, format: 'csv' });
    const { stats, sample } = await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC' });
    expect(sample.map((event) => event.tokens.input)).toEqual([10]);
    expect(stats).toMatchObject({ records: 1, events: 1, unparseable: 1 });
    const reading = await createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC' }).read({ ...time, signal });
    expect(reading.events).toHaveLength(1);
    expect(reading).toMatchObject({ unreadableFiles: 1 });
  });

  it('reads every record of a JSON file with a byte order mark', async () => {
    const path = join(dir, 'usage.json');
    const ts = '2026-12-02T01:00:00Z';
    // Only the leading mark is dropped: a model name containing one stays unusual and falls back to the id.
    await writeFile(path, `${BOM}[${line(ts, 1)},${line(ts, 2, `tool${BOM}-small`)}]`);
    const source = createDeclarativeSource(definition({ path, format: 'json' }), { homeDir: dir, timeZone: 'UTC' });
    const reading = await source.read({ ...time, signal });
    expect(reading.events.map((event) => [event.tokens.input, event.model])).toEqual([
      [1, 'tool-small'],
      [2, 'my-tool'],
    ]);
    expect(reading).not.toHaveProperty('unreadableFiles');
  });

  it('accepts a byte order mark only at the start of a JSONL file', async () => {
    const path = join(dir, 'usage.jsonl');
    const ts = '2026-12-02T01:00:00Z';
    await writeFile(
      path,
      [BOM + line(ts, 1), line(ts, 2, `tool${BOM}-small`), BOM + line(ts, 3), line(ts, 4)].join('\n'),
    );
    const { stats, sample } = await testDeclarativeSource(definition({ path }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect(sample.map((event) => [event.tokens.input, event.model])).toEqual([
      [1, 'tool-small'],
      [2, 'my-tool'],
      [4, 'tool-small'],
    ]);
    expect(stats).toMatchObject({ records: 3, unparseable: 1 });
  });

  it('removes only one leading byte order mark', async () => {
    const path = join(dir, 'usage.jsonl');
    await writeFile(path, BOM + BOM + line('2026-12-02T01:00:00Z', 1));
    const { stats } = await testDeclarativeSource(definition({ path }), time, { homeDir: dir, timeZone: 'UTC' });
    expect(stats).toMatchObject({ records: 0, unparseable: 1 });
  });

  it.each(['ts', '"ts"'])('reads a CSV file with a byte order mark before the header %s', async (header) => {
    const path = join(dir, 'usage.csv');
    await writeFile(path, `${BOM}${header},usage.in\n2026-12-02T04:00:00Z,7\n`);
    const { sample } = await testDeclarativeSource(definition({ path, format: 'csv' }), time, {
      homeDir: dir,
      timeZone: 'UTC',
    });
    expect(sample.map((event) => event.tokens.input)).toEqual([7]);
  });

  it('does not follow symbolic links', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'tabane-outside-'));
    try {
      await writeFile(join(outside, 'x.jsonl'), line('2026-12-02T01:00:00Z', 10));
      await symlink(outside, join(dir, 'link'));
      await symlink(join(outside, 'x.jsonl'), join(dir, 'file-link.jsonl'));
      const pattern = compilePathPattern(join(dir, '**', '*.jsonl'), dir);
      const { files } = await findMatchingFiles(pattern, { since: SINCE, signal });
      expect(files).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('stops at the file limit', async () => {
    await Promise.all(['a', 'b', 'c'].map((name) => writeFile(join(dir, `${name}.jsonl`), '')));
    const pattern = compilePathPattern(join(dir, '*.jsonl'), dir);
    const found = await findMatchingFiles(pattern, { since: SINCE, signal }, { maxDepth: 1, maxFiles: 2 });
    expect(found.files).toHaveLength(2);
    expect(found.limitReached).toBe(true);
  });

  it('reads recent files however many older files the pattern matches', async () => {
    const old = new Date('2026-11-01T00:00:00Z');
    for (const name of ['a', 'b', 'c', 'd', 'e', 'g', 'h', 'i']) {
      const path = join(dir, `${name}.jsonl`);
      await writeFile(path, line('2026-11-01T00:00:00Z', 1));
      await utimes(path, old, old);
    }
    await writeFile(join(dir, 'f.jsonl'), line('2026-12-02T01:00:00Z', 10));
    const limits = { maxDepth: 1, maxFiles: 1 };
    const def = definition({ path: join(dir, '*.jsonl') });
    const reading = await createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC', limits }).read({
      ...time,
      signal,
    });
    expect(reading.events.map((event) => event.tokens.input)).toEqual([10]);
    expect(reading).not.toHaveProperty('unreadableFiles');
    const { stats } = await testDeclarativeSource(def, time, { homeDir: dir, timeZone: 'UTC', limits });
    expect(stats).toMatchObject({ filesMatched: 9, filesRead: 1 });
  });

  it('reports files left out by the file limit', async () => {
    for (const name of ['a', 'b', 'c']) {
      await writeFile(join(dir, `${name}.jsonl`), line('2026-12-02T01:00:00Z', 10));
    }
    const def = definition({ path: join(dir, '*.jsonl') });
    const read = (maxFiles: number) =>
      createDeclarativeSource(def, { homeDir: dir, timeZone: 'UTC', limits: { maxDepth: 1, maxFiles } }).read({
        ...time,
        signal,
      });
    const limited = await read(2);
    expect(limited.events).toHaveLength(2);
    expect(limited.unreadableFiles).toBe(1);
    const complete = await read(3);
    expect(complete.events).toHaveLength(3);
    expect(complete).not.toHaveProperty('unreadableFiles');
  });

  it('honours an aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    const source = createDeclarativeSource(definition({ path: join(dir, '*.jsonl') }), {
      homeDir: dir,
      timeZone: 'UTC',
    });
    await expect(source.read({ since: SINCE, now: NOW, signal: controller.signal })).rejects.toThrow();
  });

  it('loads a definition file with one byte order mark', async () => {
    const file = join(dir, 'def.json');
    const text = JSON.stringify(definition());
    await writeFile(file, BOM + text);
    expect(await loadDeclarativeSource(file)).toEqual(definition());
    await writeFile(file, BOM + BOM + text);
    await expect(loadDeclarativeSource(file)).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
  });

  it('loads a definition file and rejects oversized or invalid ones', async () => {
    const file = join(dir, 'def.json');
    await writeFile(
      file,
      JSON.stringify({ id: 'x-tool', path: '/l/*.jsonl', format: 'jsonl', fields: { time: 't', input: 'i' } }),
    );
    expect((await loadDeclarativeSource(file)).id).toBe('x-tool');
    const link = join(dir, 'linked.json');
    await symlink(file, link);
    await expect(loadDeclarativeSource(link)).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
    await writeFile(file, '{"id": ');
    await expect(loadDeclarativeSource(file)).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
    await writeFile(file, ' '.repeat(70 * 1024));
    await expect(loadDeclarativeSource(file)).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
    await expect(loadDeclarativeSource(join(dir, 'missing.json'))).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
  });
});
