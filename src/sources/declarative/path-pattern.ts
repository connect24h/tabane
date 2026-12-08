// Path patterns for declarative sources: an absolute path (or ~/...) whose segments may use
// `*` (any characters within a segment), `?` (one character) and `**` (any number of directories).

import { relative } from 'node:path';
import { TabaneError } from '../../core/errors.ts';
import { expandHome, pathModule } from '../../io/paths.ts';
import { walkFiles } from '../../io/walk.ts';
import type { WalkFile } from '../../io/walk.ts';

/** A compiled pattern: the literal directory to start from and a matcher for paths below it. */
export interface PathPattern {
  readonly base: string;
  /** Whether the pattern can match below the first level of `base` */
  readonly recursive: boolean;
  /** Tests a path relative to `base`, with either separator */
  matches(relativePath: string): boolean;
}

const WILDCARD = /[*?]/;

function escapeRegExp(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function segmentRegExp(segment: string): string {
  return escapeRegExp(segment).replaceAll('*', '[^/]*').replaceAll('?', '[^/]');
}

/**
 * Compiles a pattern. `~/` expands to `homeDir`.
 * @throws TabaneError SOURCE_INVALID when the pattern is not absolute
 */
export function compilePathPattern(pattern: string, homeDir: string, platform = process.platform): PathPattern {
  const path = pathModule(platform);
  const expanded = expandHome(pattern, homeDir, platform);
  if (!path.isAbsolute(expanded)) {
    throw new TabaneError('SOURCE_INVALID', 'source path must be absolute or start with ~/');
  }
  const normalized = path.normalize(expanded);
  // Keep drive and UNC roots intact even when the first path segment is a wildcard.
  const { root } = path.parse(normalized);
  const segments = normalized.slice(root.length).split(/[\\/]+/);
  const firstWild = segments.findIndex((segment) => WILDCARD.test(segment));
  const literal = firstWild === -1 ? segments.slice(0, -1) : segments.slice(0, firstWild);
  const base = root + literal.join(path.sep);
  const rest = firstWild === -1 ? segments.slice(-1) : segments.slice(firstWild);
  // "logs/**" means every file below logs, the same as "logs/**/*".
  if (rest.at(-1) === '**') rest.push('*');

  const source = rest.map((segment) => (segment === '**' ? '(?:[^/]+/)*' : `${segmentRegExp(segment)}/`)).join('');
  const regexp = new RegExp(`^${source.slice(0, -1)}$`);
  return {
    base,
    recursive: rest.length > 1,
    matches: (relativePath) => regexp.test(relativePath.replaceAll('\\', '/')),
  };
}

/** Limits that keep a broad pattern such as "~/**" from walking the whole disk. */
export interface FindLimits {
  readonly maxDepth: number;
  readonly maxFiles: number;
}

export const DEFAULT_FIND_LIMITS: FindLimits = { maxDepth: 12, maxFiles: 10_000 };

/** A file that matched, with what the reader needs to decide whether to open it. */
export type MatchedFile = WalkFile;

/**
 * Lists matching regular files in path order. Child symlinks are skipped; a pattern may explicitly
 * name a symlink as its literal root.
 */
export async function findMatchingFiles(
  pattern: PathPattern,
  signal: AbortSignal,
  limits: FindLimits = DEFAULT_FIND_LIMITS,
): Promise<MatchedFile[]> {
  const found = await walkFiles(pattern.base, {
    matches: (path) => pattern.matches(relative(pattern.base, path)),
    maxDepth: pattern.recursive ? limits.maxDepth : 0,
    maxFiles: limits.maxFiles,
    sortEntries: false,
    followRootSymlink: true,
    signal,
  });
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
