import { lstat, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { TabaneError } from '../core/errors.ts';
import { idSchema } from '../core/usage.ts';
import { MAX_WORK_RESULTS_BYTES, parseWorkResults, type EnvironmentWorkResults } from '../core/work-results.ts';
import { readBoundedFile, writePrivateFile } from '../io/files.ts';

const SUFFIX = '.json.age';
// Leave room for age recipient headers and payload framing.
const MAX_CIPHERTEXT_BYTES = MAX_WORK_RESULTS_BYTES + 64 * 1024;

/** Returns the work snapshot filename for a valid ledger environment. */
export function workFileName(env: string): string {
  if (!idSchema.safeParse(env).success) throw new TabaneError('STORAGE_FAILED', 'Invalid env name');
  return `${env}${SUFFIX}`;
}

/** Creates the local work directory, rejecting a symbolic link in its place. */
export async function prepareWorkDirectory(root: string): Promise<string> {
  const directory = join(root, 'work');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a real work directory');
  return directory;
}

/** Atomically replaces one environment's encrypted work snapshot. */
export async function writeWorkFile(root: string, env: string, ciphertext: Uint8Array): Promise<string> {
  const filename = workFileName(env);
  try {
    if (ciphertext.byteLength > MAX_CIPHERTEXT_BYTES) throw new Error('Invalid ciphertext size');
    const path = join(await prepareWorkDirectory(root), filename);
    await writePrivateFile(path, ciphertext);
    return path;
  } catch {
    throw new TabaneError('STORAGE_FAILED', 'Cannot write work results');
  }
}

/** Reads work snapshots independently so one unreadable file cannot hide other environments. */
export async function readWorkFiles(root: string, platform: string, decrypt: (bytes: Uint8Array) => Promise<string>) {
  const snapshots: EnvironmentWorkResults[] = [];
  const problems: string[] = [];
  const directory = join(root, 'work');
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a real work directory');
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.name.endsWith(SUFFIX)) continue;
      const env = entry.name.slice(0, -SUFFIX.length);
      if (!idSchema.safeParse(env).success) {
        problems.push('Ignored a work results file with an invalid environment name in work/');
        continue;
      }
      try {
        if (!entry.isFile()) throw new Error('Expected a regular file');
        const bytes = await readBoundedFile(join(directory, entry.name), platform, MAX_CIPHERTEXT_BYTES, {
          noFollow: true,
        });
        snapshots.push({ env, results: parseWorkResults(await decrypt(bytes)) });
      } catch {
        problems.push(`Cannot read or validate work results: work/${entry.name}`);
      }
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      problems.push('Cannot list work results: work/');
    }
  }
  return { snapshots, problems };
}
