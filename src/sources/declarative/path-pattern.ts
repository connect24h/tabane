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

// Retry only the most recent star. Each retry consumes one more character, so a segment
// takes at most O(pattern length × segment length), with no recursive backtracking.
function matchesSegment(pattern: string, segment: string): boolean {
  let token = 0;
  let character = 0;
  let star = -1;
  let consumed = 0;
  while (character < segment.length) {
    if (pattern[token] === '*') {
      star = token++;
      consumed = character;
    } else if (pattern[token] === '?' || pattern[token] === segment[character]) {
      token++;
      character++;
    } else if (star === -1) {
      return false;
    } else {
      token = star + 1;
      character = ++consumed;
    }
  }
  while (pattern[token] === '*') token++;
  return token === pattern.length;
}

function matchesPath(pattern: readonly string[], relativePath: string): boolean {
  const segments = relativePath.replaceAll('\\', '/').split('/');
  // reachable[i] means the pattern so far matches the first i candidate segments.
  const reachable = new Uint8Array(segments.length + 1);
  reachable[0] = 1;
  for (const token of pattern) {
    if (token === '**') {
      // Zero directories retains the current state. A nonempty directory advances it.
      for (const [i, segment] of segments.entries()) {
        if (segment !== '' && reachable[i] === 1) reachable[i + 1] = 1;
      }
    } else {
      // Read the previous row from right to left so advancing cannot reuse this token.
      for (let i = segments.length - 1; i >= 0; i--) {
        reachable[i + 1] = reachable[i] === 1 && matchesSegment(token, segments[i] ?? '') ? 1 : 0;
      }
      reachable[0] = 0;
    }
  }
  return reachable[segments.length] === 1;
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

  return {
    base,
    recursive: rest.length > 1,
    matches: (relativePath) => matchesPath(rest, relativePath),
  };
}

/** Limits that keep a broad pattern such as "~/**" from walking the whole disk. */
export interface FindLimits {
  readonly maxDepth: number;
  /** Counts only files modified since the requested time, so old history cannot crowd out recent files */
  readonly maxFiles: number;
}

export const DEFAULT_FIND_LIMITS: FindLimits = { maxDepth: 12, maxFiles: 10_000 };

/** A file that matched, with what the reader needs to decide whether to open it. */
export type MatchedFile = WalkFile;

/** The files to read, and what was left out. */
export interface FoundFiles {
  /** Matching files modified since the requested time, in path order */
  readonly files: readonly MatchedFile[];
  /** Files the pattern matched, including older ones that need no reading */
  readonly filesMatched: number;
  /** Whether the search stopped at `maxFiles` with more files left to read */
  readonly limitReached: boolean;
}

/**
 * Lists matching regular files that may hold records at or after `since`. Child symlinks are skipped;
 * a pattern may explicitly name a symlink as its literal root.
 */
export async function findMatchingFiles(
  pattern: PathPattern,
  { since, signal }: { readonly since: Date; readonly signal: AbortSignal },
  limits: FindLimits = DEFAULT_FIND_LIMITS,
): Promise<FoundFiles> {
  let filesMatched = 0;
  const found = await walkFiles(pattern.base, {
    matches: (path) => {
      const matched = pattern.matches(relative(pattern.base, path));
      if (matched) filesMatched++;
      return matched;
    },
    maxDepth: pattern.recursive ? limits.maxDepth : 0,
    // One file over the limit shows that something was left out.
    maxFiles: limits.maxFiles + 1,
    since,
    sortEntries: false,
    followRootSymlink: true,
    signal,
  });
  const files = found.slice(0, limits.maxFiles).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, filesMatched, limitReached: found.length > limits.maxFiles };
}
