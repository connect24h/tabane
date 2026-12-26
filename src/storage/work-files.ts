import { lstat, mkdir, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { TabaneError } from '../core/errors.ts';
import { idSchema } from '../core/usage.ts';
import { MAX_WORK_RESULTS_BYTES, parseWorkResults, type EnvironmentWorkResults } from '../core/work-results.ts';
import { readBoundedFile, writePrivateFile } from '../io/files.ts';
import type { ReadBudget } from './month-files.ts';

const SUFFIX = '.json.age';
// Leave room for age recipient headers and payload framing.
const MAX_CIPHERTEXT_BYTES = MAX_WORK_RESULTS_BYTES + 64 * 1024;
/** Environments read per dashboard build; the rest are reported, not read. */
export const MAX_WORK_FILES = 64;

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
export async function readWorkFiles(
  root: string,
  platform: string,
  decrypt: (bytes: Uint8Array) => Promise<string>,
  budget?: ReadBudget,
) {
  const snapshots: EnvironmentWorkResults[] = [];
  const problems: string[] = [];
  const directory = join(root, 'work');
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a real work directory');
    const entries = [];
    let scanned = 0;
    let invalid = false;
    for await (const entry of await opendir(directory)) {
      if (++scanned > 4096) {
        problems.push('Stopped scanning work/ after 4096 entries');
        break;
      }
      if (!entry.name.endsWith(SUFFIX)) continue;
      if (!idSchema.safeParse(entry.name.slice(0, -SUFFIX.length)).success) {
        invalid = true;
        continue;
      }
      entries.push(entry);
    }
    if (invalid) problems.push('Ignored a work results file with an invalid environment name in work/');
    let considered = 0;
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (considered === MAX_WORK_FILES) {
        problems.push(
          `Skipped work results beyond the limit of ${MAX_WORK_FILES} environments, starting with work/${entry.name}`,
        );
        break;
      }
      considered += 1;
      const env = entry.name.slice(0, -SUFFIX.length);
      try {
        if (!entry.isFile()) throw new Error('Expected a regular file');
        const path = join(directory, entry.name);
        // age output is never smaller than its plaintext, so charging the ciphertext also bounds the decrypted text.
        if (budget !== undefined && (await lstat(path)).size > budget.remainingBytes) {
          problems.push(`Skipped work results over the total read limit, starting with work/${entry.name}`);
          break;
        }
        const bytes = await readBoundedFile(path, platform, MAX_CIPHERTEXT_BYTES, { noFollow: true });
        if (budget !== undefined) {
          if (bytes.byteLength > budget.remainingBytes) {
            problems.push(`Skipped work results over the total read limit, starting with work/${entry.name}`);
            break;
          }
          budget.remainingBytes -= bytes.byteLength;
        }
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
