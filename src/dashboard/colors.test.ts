import { expect, it } from 'vitest';
import { accountColor, compareSources, modelColors, seriesColor } from './colors.ts';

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
