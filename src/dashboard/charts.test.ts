import { expect, it } from 'vitest';
import { historyChart } from './charts.ts';
import { renderNode } from './nodes.ts';
import { renderDashboard } from './render.ts';
import { sourceLabel } from './i18n.ts';
import { syntheticDashboardInput } from './test-fixtures.ts';

it('formats weekly history reset timestamps in the selected zone and shows cycle labels', () => {
  const input = syntheticDashboardInput('ja');
  const html = renderNode(historyChart(input.windows, input.lang, input.timeZone));
  expect(html).toContain('23:20');
  expect(html).toContain('途中');
  expect(html).toContain('aria-label="週の枠の推移');
  expect(html).toMatch(/<text[^>]*y="178"/);
});

it('keeps weekly chart bars and their legend in the same fixed source order', () => {
  const input = syntheticDashboardInput();
  const base = input.windows.find((account) => account.history.length > 0)!;
  const windows = ['zeta', 'openrouter', 'grok', 'agy', 'codex', 'alpha', 'claude'].map((source) => ({
    ...base,
    source,
  }));
  const expected = ['claude', 'codex', 'agy', 'grok', 'openrouter', 'alpha', 'zeta'];
  const chart = historyChart(windows, input.lang, input.timeZone);
  const titles = chart.children.filter((node) => node.tag === 'g').map((node) => node.children[0]!.text!);
  expect(
    expected.map((source) => titles.findIndex((title) => title.startsWith(`${sourceLabel(source, 'en')} `))),
  ).toEqual([0, 12, 24, 36, 48, 60, 72]);
  const html = renderDashboard({ ...input, windows });
  const legend = html.slice(html.indexOf('Weekly-window history'), html.indexOf('id="cycles"'));
  const indices = expected.map((source) => legend.indexOf(`<span>${sourceLabel(source, 'en')}`));
  expect(indices.every((index) => index >= 0)).toBe(true);
  expect(indices).toEqual([...indices].sort((a, b) => a - b));
});
