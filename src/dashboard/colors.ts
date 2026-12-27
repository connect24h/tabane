import type { AccountWindow } from '../core/goals/accounts.ts';

/** Fixed series palette, separate from warning and critical status colours. */
// Environment series colours. Markup refers to them as CSS variables (--series-1 to --series-8 in styles.ts) so
// the light theme can use darker values that reach 3:1 on white. These hex values are the dark-theme values,
// used directly only for unknown CLIs, whose colours are mixed into account and model shades.
// Environment markers are round and CLI markers square, so the two families are not read as one another.
export const PALETTE = [
  '#4085c4',
  '#d5972c',
  '#c06b9d',
  '#5bbeb4',
  '#899939',
  '#9787d7',
  '#cf7e7e',
  '#6c8897',
] as const;
const SERIES = PALETTE.map((_, index) => `var(--series-${index + 1})`);
const SOURCE_COLORS = new Map([
  ['claude', '#d97757'],
  ['codex', '#10a37f'],
  ['agy', '#3b82f6'],
  ['grok', '#737a86'],
  ['openrouter', '#8b5cf6'],
]);
const SOURCE_ORDER = [...SOURCE_COLORS.keys()];

/** Orders known CLIs first in product order, followed by unknown sources alphabetically. */
export function compareSources(a: string, b: string): number {
  const rank = (source: string) => {
    const index = SOURCE_ORDER.indexOf(source);
    return index < 0 ? SOURCE_ORDER.length : index;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

const WINDOW_ORDER = ['7d', '5h', '3p-7d', '3p-5h'];

/** Orders the standard windows before third-party ones, weekly first, followed by other names alphabetically. */
export function compareWindows(a: string, b: string): number {
  const rank = (window: string) => {
    const index = WINDOW_ORDER.indexOf(window);
    return index < 0 ? WINDOW_ORDER.length : index;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

/** Orders cards by CLI, account name and account number; the window settles accounts that report several. */
export function compareAccounts(a: AccountWindow, b: AccountWindow): number {
  return (
    compareSources(a.source, b.source) ||
    (a.accountLabel ?? '').localeCompare(b.accountLabel ?? '') ||
    a.account - b.account ||
    compareWindows(a.window, b.window)
  );
}

function mix(base: string, target: number, amount: number): string {
  const channels = [1, 3, 5].map((offset) => {
    const channel = parseInt(base.slice(offset, offset + 2), 16);
    return Math.round(channel + (target - channel) * amount)
      .toString(16)
      .padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

/** Uses the CLI base colour for the first account, with lighter and darker shades after it. */
export function accountColor(source: string, indexInSource: number, sources: readonly string[]): string {
  const base = seriesColor(source, sources, true);
  if (indexInSource === 0) return base;
  const amount = 0.35 + 0.5 * (1 - 1 / Math.ceil(indexInSource / 2));
  return mix(base, indexInSource % 2 === 1 ? 255 : 0, amount);
}

/** Derives stable model tints from their ledger source, independent of model rank or selected range. */
export function modelColors(
  entries: readonly { readonly source: string; readonly model: string }[],
  sources: readonly string[] = entries.map((entry) => entry.source),
): ReadonlyMap<string, string> {
  const colors = new Map<string, string>();
  // A model used through multiple CLIs keeps the first CLI in the fixed order as its colour owner.
  for (const { source, model } of [...entries].sort((a, b) => compareSources(a.source, b.source))) {
    if (colors.has(model)) continue;
    let hash = 2166136261;
    for (const char of model) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
    const tint = (hash % 501) / 1000;
    const base = seriesColor(source, sources, true);
    colors.set(model, mix(base, 255, tint));
  }
  return colors;
}
/** Returns stable colours by sorted name: fixed hex colours for CLIs, theme-aware CSS variables for environments. */
export function seriesColor(name: string, names: readonly string[], source = false): string {
  const known = source ? SOURCE_COLORS.get(name) : undefined;
  if (known !== undefined) return known;
  const ordered = [...new Set(names)].filter((key) => !source || !SOURCE_COLORS.has(key)).sort();
  const index = Math.max(0, ordered.indexOf(name)) % PALETTE.length;
  return (source ? PALETTE[index] : SERIES[index]) ?? PALETTE[0];
}
