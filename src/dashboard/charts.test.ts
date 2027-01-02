import { expect, it } from 'vitest';
import { barChart, calendarChart, historyChart, historyLegend } from './charts.ts';
import { renderNode } from './nodes.ts';
import { renderDashboard } from './render.ts';
import { sourceLabel } from './i18n.ts';
import { dashboardInput, ledger, syntheticDashboardInput } from './test-fixtures.ts';
import { buildDashboardView } from './view.ts';

it('formats weekly history reset timestamps in the selected zone and shows cycle labels', () => {
  const input = syntheticDashboardInput('ja');
  const html = renderNode(historyChart(input.windows, input.lang, input.timeZone));
  expect(html).toContain('23:20');
  expect(html).toContain('途中');
  expect(html).toContain('aria-label="週の枠の推移');
  expect(html).toMatch(/<text[^>]*y="178"/);
});

it.each([
  { lang: 'ja', current: '途中', completed: '終了', day: '12/10' },
  { lang: 'en', current: 'In progress', completed: 'Completed', day: '10/12' },
] as const)(
  'labels only unanimously current weekly columns as in progress in $lang',
  ({ lang, current, completed, day }) => {
    const base = syntheticDashboardInput(lang).windows.find((account) => account.history.length > 0)!;
    const ended = { resetsAt: '2026-12-03T10:00:00Z', usedPercent: 80, inProgress: false };
    const active = { resetsAt: '2026-12-10T11:30:00Z', usedPercent: 30, inProgress: true };
    const first = { ...base, source: 'claude', history: [ended, active] };
    const second = { ...base, source: 'codex', history: [ended] };
    const mixed = historyChart([first, second], lang, 'UTC');
    expect(mixed.children.filter((node) => node.tag === 'text').at(-1)?.text).toBe(day);
    const titles = mixed.children.filter((node) => node.tag === 'g').map((bar) => bar.children[0]?.text);
    expect(titles[1]).toContain(`11:30 · ${current}`);
    expect(titles[2]).toContain(`10:00 · ${completed}`);

    const ongoing = historyChart([first, { ...second, history: [active] }], lang, 'UTC');
    expect(ongoing.children.filter((node) => node.tag === 'text').at(-1)?.text).toBe(current);
  },
);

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
    expected.map((source) =>
      titles.findIndex((title) => title.split('\n')[0]?.split(' · ')[0] === sourceLabel(source, 'en')),
    ),
  ).toEqual([0, 12, 24, 36, 48, 60, 72]);
  const html = renderDashboard({ ...input, windows });
  const legend = html.slice(html.indexOf('Weekly-window history'), html.indexOf('id="cycles"'));
  const indices = expected.map((source) => legend.indexOf(`<span>${sourceLabel(source, 'en')}`));
  expect(indices.every((index) => index >= 0)).toBe(true);
  expect(indices).toEqual([...indices].sort((a, b) => a - b));
});

it('shares distinguishable account colors and labels across weekly bars and the legend', () => {
  const input = syntheticDashboardInput('ja');
  const accounts = input.windows.filter(({ source, window }) => source === 'claude' && window === '7d');
  const chart = historyChart(accounts, input.lang, input.timeZone);
  const bars = chart.children.filter(({ tag }) => tag === 'g');
  expect(new Set(bars.map((bar) => bar.children[1]?.attrs.fill)).size).toBe(2);
  const labels = bars.map((bar) => bar.children[0]?.text);
  expect(labels.some((text) => /^Claude · アカウント\d\/2/.test(text ?? ''))).toBe(true);
  expect(labels.some((text) => text?.startsWith('Claude · secondary'))).toBe(true);
  const legend = renderDashboard(input).split('id="cycles"')[0]?.split('id="cycles-title"')[1];
  expect(legend).toContain('Claude · secondary');
  for (const bar of bars) expect(legend).toContain(`background:${String(bar.children[1]?.attrs.fill)}`);
});

it('names the third-party weekly window apart from the standard one and keeps the two in a fixed order', () => {
  const input = syntheticDashboardInput();
  const base = input.windows.find((account) => account.history.length > 0 && account.window === '7d')!;
  const standard = { ...base, source: 'agy', accountLabel: 'gemini-primary', account: 1, accounts: 1 };
  const thirdParty = { ...standard, window: '3p-7d' };
  const unchanged = `${sourceLabel('agy', 'en')} · gemini-primary`;
  const expected = [unchanged, `${unchanged} · 3p-7d`];
  for (const windows of [
    [standard, thirdParty],
    [thirdParty, standard],
  ]) {
    const chart = historyChart(windows, 'en', input.timeZone);
    const bars = chart.children.filter(({ tag }) => tag === 'g');
    const names = bars.map((bar) => bar.children[0]?.text?.split('\n')[0]);
    expect([...new Set(names)]).toEqual(expected);
    const fills = [...new Set(bars.map((bar) => String(bar.children[1]?.attrs.fill)))];
    expect(fills).toHaveLength(2);
    const legend = historyLegend(windows, 'en');
    const swatches = legend.children.map((item) => item.children[0]?.attrs.style);
    expect(legend.children.map((item) => item.children[1]?.text)).toEqual(expected);
    expect(swatches).toEqual(fills.map((fill) => `background:${fill}`));
  }
  expect(renderNode(historyLegend([thirdParty, standard], 'ja'))).toContain('gemini-primary · 3p-7d');
});

it('exposes focusable items and native titles in token, history and calendar charts', () => {
  const input = syntheticDashboardInput();
  const view = buildDashboardView(input);
  const charts = [
    barChart(view.ranges[30].charts.env, { lang: 'en', group: 'env', color: () => '#000000', title: 'Daily tokens' }),
    historyChart(input.windows, input.lang, input.timeZone),
    calendarChart(view.calendar, input.lang),
  ];
  for (const chart of charts) {
    const items = chart.children.filter(({ attrs }) => Object.hasOwn(attrs, 'data-tip'));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.attrs.tabindex).toBe(0);
      expect(item.children[0]?.tag).toBe('title');
      expect(item.children[0]?.text).toBeTruthy();
    }
  }
});

it('rounds only the top segment of each stacked bar and scales the calendar to the panel width', () => {
  const input = syntheticDashboardInput();
  const view = buildDashboardView(input);
  const chart = view.ranges[7].charts.env;
  const html = renderNode(barChart(chart, { lang: 'en', group: 'env', color: () => '#000000', title: 'Daily tokens' }));
  const caps = html.match(/q0-2 2-2/g) ?? [];
  expect(caps).toHaveLength(chart.buckets.filter((bucket) => bucket.total > 0).length);
  const calendar = calendarChart(view.calendar, 'en');
  expect(calendar.attrs).toMatchObject({ viewBox: '0 0 766 116', width: '100%' });
  expect(calendar.attrs).not.toHaveProperty('height');
});

it('labels a spend-only calendar day as used instead of as a day without data', () => {
  const day = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, events: 0, costUsd: 2.25 };
  const months = [ledger({ days: { '2026-12-03': { openrouter: { spend: day } } } })];
  const view = buildDashboardView(dashboardInput({ months }));
  const html = renderNode(calendarChart(view.calendar, 'en'));
  expect(html).toContain('2026-12-03: Used (no token count)');
  expect(html).toContain('2026-12-02: No data');
  expect(html.match(/var\(--h1\)/g)).toHaveLength(1);
});
