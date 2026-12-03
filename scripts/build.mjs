import { chmod, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { z } from 'zod';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = z
  .object({ version: z.string().min(1) })
  .parse(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf-8')));
const output = fileURLToPath(new URL('../dist/tabane.mjs', import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: ['src/cli/bin.ts'],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
  external: ['node:*'],
  define: { __TABANE_VERSION__: JSON.stringify(manifest.version) },
  minify: false,
  legalComments: 'inline',
});
await chmod(output, 0o755);
