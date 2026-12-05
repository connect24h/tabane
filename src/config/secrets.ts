// A safety net for the rule "secrets never live in config.json". The file is often copied between
// machines or pasted into issues, so a credential typed into it by mistake is refused with a hint
// to move it into a file, before anything else reads the config.

import { formatPath } from '../core/issues.ts';

/**
 * Shapes of credentials a tabane user is likely to have at hand. No config field takes a URL, so
 * any URL is treated as a possible webhook (Slack and Discord webhook URLs are bearer secrets).
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /AGE-SECRET-KEY-1/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bxai-[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxoxb-[A-Za-z0-9-]{16,}/,
  /\b[a-z][a-z0-9+.-]*:\/\//i,
];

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
      if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) found.push(formatPath(path));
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
