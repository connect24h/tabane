import { expect, it } from 'vitest';
import { parseSessionTrace } from '../core/session-trace.ts';
import { renderDashboard } from './render.ts';
import { dashboardInput } from './test-fixtures.ts';

const group = { runs: 3, tokens: 12345, toolErrors: 2 };
const report = {
  period: { until: '2026-12-31T08:00:00Z' },
  trace: {
    byHarness: { claude: group, codex: group },
    topTasks: [{ title: 'SECRET_MARKER' }],
    truncated: [42],
    timedOut: false,
  },
};

it('shows local aggregates only and flags incomplete samples in both languages', () => {
  const sessionTrace = parseSessionTrace(JSON.stringify(report));
  expect(JSON.stringify(sessionTrace)).not.toContain('SECRET_MARKER');
  for (const lang of ['ja', 'en'] as const) {
    const html = renderDashboard(dashboardInput({ lang, sessionTrace }));
    expect(html).toContain('12,345');
    expect(html).toContain('href="#session-trace">Stratum</a>');
    expect(html).toContain(lang === 'ja' ? '一部のログ' : 'Partial results');
    expect(html).not.toContain('SECRET_MARKER');
  }
  expect(renderDashboard(dashboardInput({}))).not.toContain('id="session-trace"');
});

it('rejects malformed reports and invalid counts without echoing input', () => {
  for (const text of ['SECRET_MARKER', '{}', JSON.stringify(report).replace('12345', '-1')]) {
    expect(() => parseSessionTrace(text)).toThrow('Invalid session trace');
  }
});

it('uses the configured explorer link instead of adding a second Stratum link', () => {
  const sessionTrace = parseSessionTrace(JSON.stringify(report));
  const links = [{ label: 'Stratum', href: './stratum.html' }];
  const html = renderDashboard(dashboardInput({ sessionTrace, links }));
  expect(html).toContain('href="./stratum.html">Stratum</a>');
  expect(html).not.toContain('href="#session-trace">Stratum</a>');
  expect(html).toContain('id="session-trace"');
});
