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
