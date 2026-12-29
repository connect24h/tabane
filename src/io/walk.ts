import { lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** A matching regular file and the metadata used to decide whether to read it. */
export interface WalkFile {
  readonly path: string;
  readonly size: number;
  readonly modifiedAt: Date;
}

/** Explicit traversal limits and selection rules; child symlinks are not followed. */
export interface WalkOptions {
  readonly maxDepth: number;
  readonly maxFiles?: number;
  readonly since?: Date;
  readonly signal?: AbortSignal;
  readonly sortEntries?: boolean;
  /** A declarative pattern may explicitly name a root symlink; CLI discovery refuses it. */
  readonly followRootSymlink?: boolean;
  readonly matches: (path: string, name: string) => boolean;
}

function ignoreMissing(error: unknown): undefined {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
  throw error;
}

/** Skips missing logs but propagates traversal errors so a partial recount cannot replace recorded usage. */
export async function walkFiles(root: string, options: WalkOptions): Promise<WalkFile[]> {
  const found: WalkFile[] = [];
  const maxFiles = options.maxFiles ?? Number.MAX_SAFE_INTEGER;
  async function walk(dir: string, depth: number): Promise<void> {
    options.signal?.throwIfAborted();
    const inspect = depth === 0 && options.followRootSymlink ? stat : lstat;
    const info = await inspect(dir).catch(ignoreMissing);
    if (!info?.isDirectory()) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(ignoreMissing);
    if (entries === undefined) return;
    const ordered = options.sortEntries === false ? entries : entries.toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of ordered) {
      options.signal?.throwIfAborted();
      if (found.length >= maxFiles) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < options.maxDepth) await walk(path, depth + 1);
      else if (entry.isFile() && options.matches(path, entry.name)) {
        const file = await lstat(path).catch(ignoreMissing);
        if (file?.isFile() && (options.since === undefined || file.mtime >= options.since)) {
          found.push({ path, size: file.size, modifiedAt: file.mtime });
        }
      }
    }
  }
  await walk(root, 0);
  return found;
}
