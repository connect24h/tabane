import { execFileSync } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { z } from 'zod';
import { bundledPackageDirs, readBundledPackages, renderNotices } from './third-party-notices.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = z
  .object({ version: z.string().min(1) })
  .parse(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf-8')));
const output = fileURLToPath(new URL('../dist/tabane.mjs', import.meta.url));
let version = manifest.version;
try {
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: root,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (/^[0-9a-f]+$/.test(commit)) version += `+${commit}`;
} catch {
  // Source archives can be built without a Git checkout or executable.
}

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/cli/bin.ts'],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node\n// Bundled third-party packages and their licences: THIRD_PARTY_NOTICES.md' },
  external: ['node:*'],
  define: { __TABANE_VERSION__: JSON.stringify(version) },
  minify: false,
  legalComments: 'inline',
  metafile: true,
});
await chmod(output, 0o755);
const packages = await readBundledPackages(root, bundledPackageDirs(result.metafile.inputs));
await writeFile(new URL('../dist/THIRD_PARTY_NOTICES.md', import.meta.url), renderNotices('tabane', packages));
