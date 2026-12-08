import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { bundledPackageDirs, readBundledPackages, renderNotices } from '../scripts/third-party-notices.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

describe('third-party notices', () => {
  it('finds each bundled package once, including scoped packages nested by pnpm', () => {
    expect(
      bundledPackageDirs({
        'src/cli/bin.ts': {},
        'node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/core.js': {},
        'node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js': {},
        'node_modules/.pnpm/@noble+hashes@2.0.1/node_modules/@noble/hashes/sha2.js': {},
      }),
    ).toEqual([
      'node_modules/.pnpm/@noble+hashes@2.0.1/node_modules/@noble/hashes',
      'node_modules/.pnpm/zod@4.6.7/node_modules/zod',
    ]);
  });

  it('reads packages given by absolute paths, as esbuild reports inputs on another drive', async () => {
    const temporary = await mkdtemp(join(tmpdir(), 'tabane-notices-'));
    try {
      const dir = join(temporary, 'node_modules', 'example');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'example', version: '1.2.3', license: 'MIT' }));
      await writeFile(join(dir, 'LICENSE'), 'MIT License\n');
      const packages = await readBundledPackages(join(temporary, 'elsewhere'), [dir]);
      expect(packages).toEqual([{ name: 'example', version: '1.2.3', license: 'MIT', text: 'MIT License' }]);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it('covers every package in the real bundle with its version and licence text', async () => {
    const result = await build({
      absWorkingDir: root,
      entryPoints: ['src/cli/bin.ts'],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      external: ['node:*'],
      define: { __TABANE_VERSION__: '"test"' },
      outfile: 'unused.mjs',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    const packages = await readBundledPackages(root, bundledPackageDirs(result.metafile.inputs));
    const names = packages.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(['age-encryption', 'zod']));
    const notices = renderNotices('tabane', packages);
    for (const { name, version, text } of packages) {
      expect(text.length).toBeGreaterThan(100);
      expect(notices).toContain(`## ${name} ${version}`);
    }
  });
});
