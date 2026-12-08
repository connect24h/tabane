import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const LICENSE_FILE = /^licen[cs]e(\.(md|txt))?$/i;

/**
 * Returns the package directories (relative to the build root, or absolute when esbuild cannot express
 * them relatively, as on another Windows drive) that contributed files to a bundle,
 * from the `inputs` of an esbuild metafile. pnpm nests packages, so the last node_modules segment wins.
 * @param {Record<string, unknown>} inputs
 * @returns {string[]} sorted, without duplicates
 */
export function bundledPackageDirs(inputs) {
  const dirs = new Set();
  for (const path of Object.keys(inputs)) {
    const at = path.lastIndexOf('node_modules/');
    if (at === -1) continue;
    const rest = path.slice(at + 'node_modules/'.length).split('/');
    const name = rest[0]?.startsWith('@') ? rest.slice(0, 2).join('/') : rest[0];
    if (name) dirs.add(path.slice(0, at) + 'node_modules/' + name);
  }
  return [...dirs].sort();
}

/**
 * Reads name, version, licence and licence text of each bundled package. Throws when a package
 * ships no licence file, so a build never publishes a bundle without its notices.
 * @param {string} root
 * @param {readonly string[]} dirs
 * @returns {Promise<{ name: string, version: string, license: string, text: string }[]>}
 */
export async function readBundledPackages(root, dirs) {
  const packages = await Promise.all(
    dirs.map(async (dir) => {
      const manifest = JSON.parse(await readFile(join(resolve(root, dir), 'package.json'), 'utf-8'));
      const file = (await readdir(resolve(root, dir))).find((entry) => LICENSE_FILE.test(entry));
      if (file === undefined) throw new Error(`No licence file in bundled package ${manifest.name} (${dir})`);
      const text = (await readFile(join(resolve(root, dir), file), 'utf-8')).trim();
      return { name: manifest.name, version: manifest.version, license: manifest.license ?? 'UNKNOWN', text };
    }),
  );
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Renders THIRD_PARTY_NOTICES.md for the given packages.
 * @param {string} product
 * @param {readonly { name: string, version: string, license: string, text: string }[]} packages
 * @returns {string}
 */
export function renderNotices(product, packages) {
  const sections = packages.map(
    ({ name, version, license, text }) =>
      `## ${name} ${version}\n\nLicense: ${license}\n\n\`\`\`text\n${text}\n\`\`\`\n`,
  );
  return [
    '# Third-party notices',
    '',
    `The ${product} bundle includes the following packages. Each is distributed under the licence reproduced below.`,
    '',
    ...sections,
  ].join('\n');
}
