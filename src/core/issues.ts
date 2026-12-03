// Turns Zod issues into short lines for error messages. Messages name where the problem is and
// what was expected, never the value that was found, because a misplaced value may be a secret.

import type { z } from 'zod';

type Issue = z.core.$ZodIssue;
type PathSegment = PropertyKey;

const MAX_LINES = 10;

/** Keys copied from the input are shown only when they look like ordinary identifiers. */
const SAFE_KEY = /^[A-Za-z0-9_$-]{1,64}$/;

/** Formats an issue path like `goals.monthlyBudgetUsd.my-tool` or `plugins[2]`. */
export function formatPath(path: readonly PathSegment[]): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') out += `[${segment}]`;
    else {
      const key = typeof segment === 'string' && SAFE_KEY.test(segment) ? segment : '<key>';
      out += out === '' ? key : `.${key}`;
    }
  }
  return out === '' ? '(root)' : out;
}

/** How deep a union branch got before failing: the branch the user most likely meant. */
function depth(issues: readonly Issue[]): number {
  return Math.max(0, ...issues.map((issue) => issue.path.length));
}

function flatten(issues: readonly Issue[], prefix: readonly PathSegment[]): { path: PathSegment[]; issue: Issue }[] {
  return issues.flatMap((issue) => {
    const path = [...prefix, ...issue.path];
    if (issue.code === 'invalid_union' && issue.errors.length > 0) {
      const best = issue.errors.reduce((a, b) =>
        depth(b) > depth(a) || (depth(b) === depth(a) && b.length < a.length) ? b : a,
      );
      // A union of a boolean and an object reports "expected boolean" at the union itself when an
      // object branch failed deeper inside; prefer the deeper branch, which names the real field.
      if (depth(best) > 0) return flatten(best, path);
    }
    return [{ path, issue }];
  });
}

function message(issue: Issue): string {
  if (issue.code === 'unrecognized_keys') {
    const keys = issue.keys.map((key) => (SAFE_KEY.test(key) ? `"${key}"` : '<key>'));
    return `unknown ${keys.length === 1 ? 'key' : 'keys'} ${keys.join(', ')}`;
  }
  if (issue.code === 'invalid_union') return 'does not match any allowed form';
  return issue.message;
}

/** One line per issue (at most ten), like `storage.path: must be an absolute path or start with ~/`. */
export function describeIssues(issues: readonly Issue[]): string[] {
  const lines = flatten(issues, []).map(({ path, issue }) => `${formatPath(path)}: ${message(issue)}`);
  const unique = [...new Set(lines)];
  if (unique.length <= MAX_LINES) return unique;
  return [...unique.slice(0, MAX_LINES), `... and ${unique.length - MAX_LINES} more`];
}
