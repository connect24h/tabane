import { expect, it } from 'vitest';
import { sourceLabel } from './i18n.ts';
import type { ViewNode } from './nodes.ts';
import { dashboardPayload, prepareDashboard } from './presentation.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';
import { buildDashboardView } from './view.ts';

function descendants(node: ViewNode): readonly ViewNode[] {
  return [node, ...node.children.flatMap(descendants)];
}

function legendColors(legend: ViewNode): ReadonlyMap<string, string> {
  return new Map(
    legend.children.map((row) => [row.children[1]!.text!, String(row.children[0]!.attrs.style).slice(11)]),
  );
}

it('uses stable source-derived model shades consistently in bars, legends and shares across ranges', () => {
  const sources = {
    claude: { 'opaque-model-a': usage, 'opaque-model-b': { ...usage, input: 11 } },
    codex: { 'opaque-model-c': usage, 'opaque-model-d': { ...usage, input: 12 } },
  };
  const input = dashboardInput({ months: [ledger({ days: { '2026-12-03': sources } })] });
  const panels = prepareDashboard(input, buildDashboardView(input));
  const colors = legendColors(panels.ranges[30].charts.model.legend);
  for (const [source, models] of Object.entries(sources)) {
    const base = source === 'claude' ? [217, 119, 87] : [16, 163, 127];
    const shades = Object.keys(models).map((model) => colors.get(model));
    expect(new Set(shades).size).toBe(2);
    for (const shade of shades) {
      expect(shade).toMatch(/^#[0-9a-f]{6}$/);
      const channels = shade!
        .slice(1)
        .match(/../g)!
        .map((hex) => parseInt(hex, 16));
      const tint = channels.map((value, i) => (value - base[i]!) / (255 - base[i]!));
      expect(Math.max(...tint) - Math.min(...tint)).toBeLessThan(0.04);
      expect(Math.min(...tint)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...tint)).toBeLessThanOrEqual(0.6);
    }
  }
  for (const panel of Object.values(panels.ranges)) {
    expect(legendColors(panel.charts.model.legend)).toEqual(colors);
    const shares = panel.share.children[1]!.children;
    const segments = panel.share.children[0]!.children;
    for (const [i, row] of shares.entries()) {
      const color = colors.get(row.children[1]!.text!);
      expect(row.children[0]!.attrs.style).toBe(`background:${color}`);
      expect(segments[i]!.attrs.style).toContain(`background:${color}`);
    }
    const fills = descendants(panel.charts.model.bars)
      .filter((node) => node.tag === 'path')
      .map((node) => node.attrs.fill);
    expect(new Set(fills)).toEqual(new Set(colors.values()));
  }
  const expanded = dashboardInput({
    months: [
      ...input.months,
      ledger({ env: 'another', days: { '2026-11-01': { claude: { 'earlier-model': usage } } } }),
    ],
  });
  const expandedColors = legendColors(
    prepareDashboard(expanded, buildDashboardView(expanded)).ranges[30].charts.model.legend,
  );
  expect(expandedColors).toEqual(colors);
});

it('orders source columns, their values and source legends by CLI order then unknown names', () => {
  const sources = ['zeta', 'openrouter', 'grok', 'agy', 'codex', 'alpha', 'claude'];
  const expected = ['claude', 'codex', 'agy', 'grok', 'openrouter', 'alpha', 'zeta'];
  const input = dashboardInput({
    months: [
      ledger({
        days: {
          '2026-12-03': Object.fromEntries(
            sources.map((source, i) => [source, { model: { ...usage, input: 1000 * (i + 1) } }]),
          ),
        },
      }),
    ],
  });
  const panels = prepareDashboard(input, buildDashboardView(input));
  const expectedCells = ['7.1k', '5.1k', '4.1k', '3.1k', '2.1k', '6.1k', '1.1k'];
  for (const panel of Object.values(panels.ranges)) {
    const headers = panel.matrix.children[0]!.children[0]!.children.slice(1, 8).map((node) => node.text);
    expect(headers).toEqual(expected.map((source) => sourceLabel(source, 'en')));
    expect(panel.matrix.children[1]!.children[0]!.children.slice(1, 8).map((node) => node.text)).toEqual(expectedCells);
    expect([...legendColors(panel.charts.source.legend).keys()]).toEqual(headers);
  }
});

it('keeps each work-location dot next to its name in the table', () => {
  const input = dashboardInput({
    months: [ledger({ env: 'long-work-location', days: { '2026-12-03': { claude: { model: usage } } } })],
  });
  const panel = prepareDashboard(input, buildDashboardView(input)).ranges[30];
  const label = panel.matrix.children[1]!.children[0]!.children[0]!.children[0]!;
  expect(label.attrs.class).toBe('env-label');
  expect(label.children[0]!.attrs.class).toBe('env-dot');
  expect(label.children[1]!.text).toBe('long-work-location');
});

it('encodes only display data and omits empty tuple slots', () => {
  const input = dashboardInput();
  const presentation = prepareDashboard(input, buildDashboardView(input));
  const payload = dashboardPayload(presentation);
  expect(payload.ranges[30]).not.toHaveProperty('numbers');
  expect(payload.ranges[30]?.matrix).toEqual([
    'table',
    { class: 'matrix-table' },
    expect.arrayContaining([['tbody', [['tr', [['td', { colspan: 5 }, 'No data']]]]]]),
  ]);
});
