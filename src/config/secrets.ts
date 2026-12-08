// A safety net for the rule "secrets never live in config.json". The file is often copied between
// machines or pasted into issues, so a credential typed into it by mistake is refused with a hint
// to move it into a file, before anything else reads the config.

import { formatPath } from '../core/issues.ts';
import { isPublicDashboardUrl, isSecretLike } from '../core/rules.ts';

const MAX_DEPTH = 32;

/**
 * Returns the paths (like `notify.webhookUrlFile`) of string values that look like credentials or
 * URLs. Only paths are returned, so the values can never end up in a message.
 */
export function findSecretLikeValues(raw: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown, path: readonly PropertyKey[]): void => {
    if (path.length > MAX_DEPTH) return;
    // The top-level $schema points editors at the JSON Schema and is expected to be a URL.
    if (path.length === 1 && path[0] === '$schema') return;
    if (typeof value === 'string') {
      const dashboardHref =
        path.length === 4 &&
        path[0] === 'dashboard' &&
        path[1] === 'links' &&
        typeof path[2] === 'number' &&
        path[3] === 'href';
      if (isSecretLike(value) && !(dashboardHref && isPublicDashboardUrl(value))) found.push(formatPath(path));
    } else if (Array.isArray(value)) {
      value.forEach((item: unknown, index) => {
        walk(item, [...path, index]);
      });
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
    }
  };
  walk(raw, []);
  return found;
}
