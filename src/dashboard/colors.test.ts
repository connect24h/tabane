import { expect, it } from 'vitest';
import { accountColor, compareAccounts, compareSources, compareWindows, modelColors, seriesColor } from './colors.ts';
import { syntheticDashboardInput } from './test-fixtures.ts';

it('keeps the base color and a distinct lighter and darker shade for the next two accounts', () => {
  const sources = ['claude', 'codex', 'custom'];
  for (const source of sources) {
    const colors = [0, 1, 2].map((index) => accountColor(source, index, sources));
    expect(colors[0]).toBe(seriesColor(source, sources, true));
    expect(new Set(colors).size).toBe(3);
    expect(colors).toEqual([0, 1, 2].map((index) => accountColor(source, index, sources.toReversed())));
  }
});

it('keeps the CLI palette and fixed CLI order with alphabetical unknown sources', () => {
  const sources = ['zeta', 'grok', 'codex', 'openrouter', 'alpha', 'claude', 'agy'];
  expect([...sources].sort(compareSources)).toEqual(['claude', 'codex', 'agy', 'grok', 'openrouter', 'alpha', 'zeta']);
  expect(seriesColor('claude', sources, true)).toBe('#d97757');
  expect(seriesColor('codex', sources, true)).toBe('#10a37f');
  expect(seriesColor('alpha', sources, true)).toBe(seriesColor('alpha', ['alpha', 'zeta'], true));
  expect(seriesColor('zeta', sources, true)).not.toBe(seriesColor('alpha', sources, true));
});

it('orders the windows of one account the same way whatever the input order', () => {
  const base = syntheticDashboardInput().windows[0]!;
  const account = { ...base, source: 'agy', accountLabel: 'gemini-primary', account: 1, accounts: 1 };
  const windows = ['3p-5h', 'quota', '7d', '3p-7d', 'daily', '5h'].map((window) => ({ ...account, window }));
  const expected = ['7d', '5h', '3p-7d', '3p-5h', 'daily', 'quota'];
  const sorted = windows.toSorted(compareAccounts);
  const reversed = windows.toReversed().toSorted(compareAccounts);
  expect(sorted.map(({ window }) => window)).toEqual(expected);
  expect(reversed.map(({ window }) => window)).toEqual(expected);
  expect(expected.toReversed().sort(compareWindows)).toEqual(expected);
  // The window only settles ties: account name and number still come first.
  const other = { ...account, accountLabel: 'gemini-secondary', window: '7d' };
  const second = { ...account, account: 2, window: '7d' };
  const mixed = [other, second, ...windows].toSorted(compareAccounts);
  expect(mixed.slice(0, expected.length)).toEqual(sorted);
  expect(mixed.slice(expected.length)).toEqual([second, other]);
});

it('keeps model shades when input order changes and chooses the first CLI for a shared model name', () => {
  const entries = [
    { source: 'codex', model: 'shared' },
    { source: 'claude', model: 'shared' },
    { source: 'unknown', model: 'external' },
    { source: 'claude', model: 'claude-opus-5-5' },
    { source: 'claude', model: 'claude-sonnet-5-5' },
  ];
  expect(modelColors(entries)).toEqual(modelColors([...entries].reverse()));
  expect(modelColors(entries).get('shared')).toBe(modelColors([{ source: 'claude', model: 'shared' }]).get('shared'));
  expect(modelColors(entries).get('claude-opus-5-5')).not.toBe(modelColors(entries).get('claude-sonnet-5-5'));
  expect(modelColors(entries).get('external')).toMatch(/^#[0-9a-f]{6}$/);
  expect(modelColors([]).size).toBe(0);
});

it('derives unknown model colours from the same source palette even when some sources have only limits', () => {
  const entries = [{ source: 'zeta', model: 'external' }];
  expect(modelColors(entries, ['alpha', 'zeta']).get('external')).not.toBe(modelColors(entries).get('external'));
  expect(modelColors(entries, ['zeta', 'alpha'])).toEqual(modelColors(entries, ['alpha', 'zeta']));
});

it('uses theme-aware variables for environments and hex values for CLIs that are mixed into shades', () => {
  expect(seriesColor('vps', ['desktop', 'lab', 'laptop', 'vps'])).toBe('var(--series-4)');
  expect(seriesColor('desktop', ['vps', 'desktop'])).toBe('var(--series-1)');
  expect(seriesColor('custom', ['custom'], true)).toMatch(/^#[0-9a-f]{6}$/);
});
