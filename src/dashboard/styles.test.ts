import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DASHBOARD_STYLES, SHARED_TOKENS, THEME_TOKENS } from './styles.ts';

const doc = readFileSync(new URL('../../docs/design-tokens.md', import.meta.url), 'utf-8');
const code = (value: string) => `\`${value.replaceAll('|', '\\|')}\``;
// Table rows as trimmed cells, independent of Prettier's column padding.
const rows = doc
  .split('\n')
  .filter((line) => line.startsWith('| `'))
  .map((line) =>
    line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim()),
  );
const row = (name: string) => rows.find(([first]) => first === code(name));

it('defines the same token names for both themes', () => {
  expect(Object.keys(THEME_TOKENS.dark)).toEqual(Object.keys(THEME_TOKENS.light));
});
it('lists every theme and shared token with its exact values in docs/design-tokens.md', () => {
  for (const [name, light] of Object.entries(THEME_TOKENS.light)) {
    const dark = THEME_TOKENS.dark[name as keyof typeof THEME_TOKENS.dark];
    expect(row(name)?.slice(0, 3)).toEqual([code(name), code(light), code(dark)]);
  }
  for (const [name, value] of Object.entries(SHARED_TOKENS)) {
    expect(row(name)?.slice(0, 2)).toEqual([code(name), code(value)]);
  }
});
it('declares tokens once and keeps styles free of external resources', () => {
  for (const name of Object.keys(THEME_TOKENS.light)) {
    // Light on :root, dark once for the system preference and once for the pinned theme.
    expect(DASHBOARD_STYLES.split(`${name}: `)).toHaveLength(4);
  }
  expect(DASHBOARD_STYLES).not.toMatch(/@import|url\(|@font-face|https?:/);
  expect(DASHBOARD_STYLES).toContain('prefers-reduced-motion: reduce');
});

it('gives every light-theme environment colour at least 3:1 contrast on the surface', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };
  for (const theme of ['light', 'dark'] as const) {
    const tokens: Readonly<Record<string, string>> = THEME_TOKENS[theme];
    const series = Object.keys(tokens).filter((name) => name.startsWith('--series-'));
    expect(series).toHaveLength(8);
    for (const name of series) expect(contrast(tokens[name]!, tokens['--surface']!)).toBeGreaterThanOrEqual(3);
  }
});
