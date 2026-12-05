import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { z } from 'zod';

it('documents the generated schema check in pnpm check', async () => {
  const [manifest, contributing] = await Promise.all([
    readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    readFile(new URL('../../CONTRIBUTING.md', import.meta.url), 'utf8'),
  ]);
  const { scripts } = z.object({ scripts: z.object({ check: z.string() }) }).parse(JSON.parse(manifest));
  expect(scripts.check).toContain('node scripts/generate-schemas.ts --check');
  const command = contributing.split('\n').find((line) => line.startsWith('pnpm check '));
  expect(command).toContain('schema check');
});
