// CONTRIBUTING.md promises that test data is synthetic. This test keeps that promise: it fails when a
// test file contains something that looks like real personal data or a credential.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : testFiles(path);
    return /\.test\.ts$|test-fixtures\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** Patterns of real-looking data. Each one has a synthetic counterpart tests may use instead. */
const FORBIDDEN: readonly (readonly [string, RegExp])[] = [
  // Use addresses under the reserved .invalid domain.
  ['e-mail address', /[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*\.invalid\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
  // Use /home/user, /home/someone or a temporary directory.
  ['home directory', /\/(?:home\/(?!user\/|someone\/)[A-Za-z0-9._-]+\/|Users\/[A-Za-z0-9._-]+\/|root\/)/],
  ['API key', /\b(?:sk-or-v1-|sk-ant-|sk-proj-|ghp_|github_pat_|xox[bp]-)[A-Za-z0-9_-]{16,}/],
  ['age secret key', /AGE-SECRET-KEY-1[0-9A-Z]{58}/],
  ['webhook URL', /hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\//],
];

describe('test data is synthetic', () => {
  for (const file of [...testFiles(join(ROOT, 'src')), ...testFiles(join(ROOT, 'test'))]) {
    const rel = relative(ROOT, file);
    if (rel === join('test', 'fixture-hygiene.test.ts')) continue;
    it(`${rel} contains no real-looking personal data or credentials`, () => {
      const lines = readFileSync(file, 'utf-8').split('\n');
      const found = lines.flatMap((line, index) =>
        FORBIDDEN.filter(([, pattern]) => pattern.test(line)).map(([label]) => `${rel}:${index + 1}: ${label}`),
      );
      expect(found).toEqual([]);
    });
  }
});
