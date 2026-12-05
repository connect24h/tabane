import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { accountWindows } from '../core/goals/accounts.ts';
import { renderDashboard } from './render.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';

function populated(lang: 'en' | 'ja' = 'en') {
  const months = [
    ledger({
      limits: {
        '2026-12-03': {
          claude: [
            { name: '週', usedPercent: 80, resetsAt: '2026-12-07T00:00:00Z', observedAt: '2026-12-03T11:30:00Z' },
          ],
        },
      },
      days: { '2026-12-03': { claude: { 'test-model': usage } } },
    }),
  ];
  return dashboardInput({ lang, months, windows: accountWindows(months, new Date('2026-12-03T12:00:00Z'), 90) });
}
function executable(html: string): string {
  return /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
}
function dataBlock(html: string): string {
  return /<script type="application\/json" id="tabane-data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
}

describe('redesigned dashboard', () => {
  it('renders the default range without JavaScript and keeps the prototype section order', () => {
    const html = renderDashboard(populated());
    const staticHtml = html.replace(/<script[\s\S]*?<\/script>/g, '');
    const order = [
      'Account limits',
      'Work locations',
      'API-equivalent cost',
      'Daily tokens',
      'Weekly-window history',
      'Model share',
      'Days used (1 year)',
    ];
    let previous = -1;
    for (const label of order) {
      const index = staticHtml.indexOf(label);
      expect(index).toBeGreaterThan(previous);
      previous = index;
    }
    expect(staticHtml).toContain('test-model');
    expect(staticHtml).toContain('laptop');
    expect(staticHtml).toContain('data-range="30" aria-pressed="true"');
    expect(staticHtml).toContain('data-group="env" aria-pressed="true"');
    expect(staticHtml).toContain('80');
    expect(staticHtml).toContain('role="img"');
    expect(staticHtml).not.toContain('id="problems"');
    expect(dataBlock(html)).not.toBe('');
  });
  it.each(['en', 'ja'] as const)('uses %s for all static and preformatted dynamic labels', (lang) => {
    const html = renderDashboard(populated(lang));
    expect(html).toContain(`<html lang="${lang}">`);
    expect(html).toContain(lang === 'ja' ? '作業場所' : 'Work locations');
    expect(html).toContain(lang === 'ja' ? 'キャッシュの比率' : 'Cache ratio');
    expect(html).toContain(lang === 'ja' ? '30分前' : '30 min ago');
    expect(html).toContain(lang === 'ja' ? '週の枠の推移' : 'Weekly-window history');
  });
  it.each([
    ['en', 'Last collection', 'stopped', 'no collection for 31 h (last 2026-12-04 09:00)'],
    ['ja', '最終収集', '停止', '31時間 collect されていません（最終 2026-12-04 09:00）'],
  ] as const)('shows and safely escapes the %s collection outage', (lang, heading, badge, problem) => {
    const env = '<lab&"test">';
    const escapedEnv = '&lt;lab&amp;&quot;test&quot;&gt;';
    const input = dashboardInput({
      lang,
      timeZone: 'Asia/Tokyo',
      generatedAt: '2026-12-05T07:00:00Z',
      months: [
        ledger({ env, lastCollectedAt: '2026-12-04T00:00:00Z' }),
        ledger({ env, month: '2026-11' }),
        ledger({ env: 'idle', lastCollectedAt: '2026-12-05T06:00:00Z' }),
      ],
      problems: ['Storage warning'],
    });
    const html = renderDashboard(input);
    const staticHtml = html.replace(/<script[\s\S]*?<\/script>/g, '');
    const matrix = /<table class="matrix-table">[\s\S]*?<\/table>/.exec(staticHtml)?.[0];
    expect(matrix).toContain(heading);
    expect(matrix).toContain(escapedEnv);
    expect(matrix).toContain('2026-12-04 09:00');
    expect(matrix).toContain(`>${badge}</span>`);
    expect(matrix?.split(`>${badge}</span>`)).toHaveLength(2);
    expect(staticHtml).toContain(`<li>${escapedEnv}: ${problem}</li>`);
    expect(staticHtml.split(problem)).toHaveLength(2);
    expect(staticHtml).toContain('<li>Storage warning</li>');
    expect(html).not.toContain(env);
    expect(dataBlock(html)).not.toContain('<lab');
  });
  it.each(['<img src=x onerror=alert(1)>', '"</script><script>alert(1)</script>', '<>&\u2028\u2029'])(
    'escapes ledger values in HTML and embedded JSON: %s',
    (attack) => {
      const input = populated();
      const html = renderDashboard({
        ...input,
        months: [ledger({ env: attack, days: { '2026-12-03': { [attack]: { [attack]: usage } } } })],
        windows: input.windows.map((window) => ({
          ...window,
          source: attack,
          window: attack,
          envs: [attack],
          observingEnv: attack,
        })),
        budgets: [
          {
            source: attack,
            level: 'warning',
            spentUsd: 9,
            budgetUsd: 10,
            usedPercent: 90,
            elapsed: 0.5,
            projectedPercent: 180,
          },
        ],
        problems: [attack],
      });
      expect(html).not.toContain('<img');
      expect(html).not.toContain(attack);
      expect(html.match(/<script\b/g)).toHaveLength(2);
      const json = dataBlock(html);
      expect(json).not.toMatch(/[<>&\u2028\u2029]/);
      expect(() => {
        JSON.parse(json);
      }).not.toThrow();
      expect(html).toContain('id="problems"');
    },
  );
  it('hashes one fixed executable script independently of language and data', () => {
    const html = renderDashboard(populated());
    const script = executable(html);
    expect(script).not.toBe('');
    expect(executable(renderDashboard(populated('ja')))).toBe(script);
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|fetch\(|localStorage|sessionStorage/);
    expect(script).toContain('createElementNS');
    expect(script).toContain('textContent');
    const hash = createHash('sha256').update(script).digest('base64');
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
    expect(policy).toContain(`script-src 'sha256-${hash}'`);
    expect(policy).not.toContain('frame-ancestors');
    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('prefers-color-scheme');
    expect(html).toContain('data-theme="dark"');
    expect(html.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\/|\bsrc\s*=/);
  });
  it('distinguishes unknown, stale, reset, budget, warning and critical states', () => {
    const input = populated();
    const base = input.windows[0]!;
    const windows = [
      { ...base, usedPercent: null, projectedPercent: null },
      { ...base, usedPercent: 95, stale: true, level: 'stale' as const, account: 1, accounts: 2 },
      { ...base, usedPercent: 0, level: 'reset' as const },
    ];
    const html = renderDashboard({
      ...input,
      windows,
      budgets: [
        {
          source: 'openrouter',
          level: 'warning',
          spentUsd: 9,
          budgetUsd: 10,
          usedPercent: 90,
          elapsed: 0.5,
          projectedPercent: 180,
        },
      ],
    });
    expect(html).toContain('Unknown');
    expect(html).toContain('Stale');
    expect(html).toContain('Reset');
    expect(html).toContain('account 1/2');
    expect(html).toContain('crit');
    expect(html).toContain('Monthly budget');
    expect(html).toContain('#d97757');
  });
  it.each([
    [81, 90, ''],
    [80, 90, 'warn'],
    [75, 80, 'crit'],
    [null, 90, ''],
    [null, 80, 'crit'],
  ])(
    'colours account and budget tiles with caution at %s and critical at %i',
    (cautionPercent, warnPercent, severity) => {
      const html = renderDashboard({
        ...populated(),
        cautionPercent,
        warnPercent,
        budgets: [
          {
            source: 'openrouter',
            level: 'ok',
            spentUsd: 8,
            budgetUsd: 10,
            usedPercent: 80,
            elapsed: 0.5,
            projectedPercent: 160,
          },
        ],
      });
      expect(html.split(`class="fill ${severity}" style="width:80%"`)).toHaveLength(3);
    },
  );
});
