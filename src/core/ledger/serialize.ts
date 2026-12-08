import type { LedgerMonth } from './schema.ts';

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortKeys(v)]));
  }
  return value;
}

/** Canonical JSON: sorted keys and a trailing newline, so identical content gives identical bytes. */
export function serializeMonth(month: LedgerMonth, options: { readonly includeWorkspaces?: boolean } = {}): string {
  const data = options.includeWorkspaces === false ? { ...month, workspaces: undefined } : month;
  return `${JSON.stringify(sortKeys(data), null, 2)}\n`;
}
