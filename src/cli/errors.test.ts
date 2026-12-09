import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AppContext } from '../app/context.ts';
import { TabaneError } from '../core/errors.ts';
import { printError } from './errors.ts';
import type { CliIO } from './io.ts';

function capture(variables: Record<string, string> = {}): { io: CliIO; stderr: () => string } {
  let text = '';
  const context: AppContext = {
    environment: { platform: 'linux', homeDir: '/home/synthetic', variables },
    localTimeZone: 'UTC',
    now: () => new Date('2026-12-04T12:00:00Z'),
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  const io: CliIO = {
    stdout: { write: () => true },
    stderr: { write: (chunk: string) => (text += chunk) },
    stdin: Readable.from([]),
    context,
  };
  return { io, stderr: () => text };
}

// C0 and C1 controls other than tab and line feed.
const CONTROL = /(?![\n\t])\p{Cc}/u;

describe('printError', () => {
  const hostile = 'bad \u001b]52;c;c2VjcmV0\u0007file\u001b[2J\rforged line\nsecond\tline';

  it('strips terminal control sequences from unexpected error messages', () => {
    const { io, stderr } = capture();
    printError(new Error(hostile), io);
    expect(stderr()).toBe('tabane: unexpected error: bad ]52;c;c2VjcmV0file[2J\nforged line\nsecond\tline\n');
    expect(stderr()).not.toMatch(CONTROL);
  });

  it('strips them from thrown non-errors, expected errors and debug stacks too', () => {
    const { io, stderr } = capture({ TABANE_DEBUG: '1' });
    printError(`raw \u001b[31m${hostile}`, io);
    printError(new TabaneError('STORAGE_FAILED', `storage \u001b[31m${hostile}`), io);
    printError(new Error(hostile), io);
    expect(stderr()).toContain('tabane: unexpected error: raw [31mbad');
    expect(stderr()).toContain('tabane: storage [31mbad');
    expect(stderr()).toContain('Hint: Check the storage path');
    expect(stderr()).toContain('Error: bad ]52;c;c2VjcmV0file[2J\nforged line');
    expect(stderr()).not.toMatch(CONTROL);
  });
});
