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
