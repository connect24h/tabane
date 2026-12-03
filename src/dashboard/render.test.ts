import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { WindowStatus } from '../core/goals/windows.ts';
import { renderDashboard } from './render.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';

const windowStatus: WindowStatus = {
  source: 'claude',
  window: '5h',
  level: 'ok',
  usedPercent: 35,
  resetsAt: '2026-12-03T15:00:00Z',
  observedAt: '2026-12-03T11:00:00Z',
  elapsed: 0.5,
  projectedPercent: 70,
  unusedPercent: 30,
};

describe('renderDashboard', () => {
  it('authorizes exactly the embedded toggle script with a SHA-256 hash and restricts document embedding', () => {
    const html = renderDashboard(dashboardInput());
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(script).toBeDefined();
    const hash = createHash('sha256')
      .update(script ?? '')
      .digest('base64');
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
    expect(policy).toContain(`script-src 'sha256-${hash}'`);
    expect(policy).not.toContain("script-src 'unsafe-inline'");
    for (const directive of ['base-uri', 'form-action', 'frame-ancestors'])
      expect(policy).toContain(`${directive} 'none'`);
    expect(
      createHash('sha256')
        .update(`${script ?? ''}\n`)
        .digest('base64'),
    ).not.toBe(hash);
  });

  it('switches charts and pressed states with the standalone inline script', () => {
    const html = renderDashboard(dashboardInput());
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(script).toBeDefined();
    const panels: Record<string, { hidden: boolean }> = {
      'daily-chart': { hidden: false },
      'monthly-chart': { hidden: true },
    };
    const buttons = ['daily', 'monthly'].map((period) => ({
      listener: (): void => {
        throw new Error('Click listener was not installed');
      },
      pressed: period === 'daily' ? 'true' : 'false',
      addEventListener(_event: string, listener: () => void) {
        this.listener = listener;
      },
      getAttribute() {
        return period;
      },
      setAttribute(_name: string, value: string) {
        this.pressed = value;
      },
    }));
    runInNewContext(script ?? '', {
      document: {
        querySelectorAll: () => buttons,
        getElementById: (id: string) => panels[id],
      },
    });
    buttons[1]?.listener();
    expect(panels['daily-chart']?.hidden).toBe(true);
    expect(panels['monthly-chart']?.hidden).toBe(false);
    expect(buttons.map((button) => button.pressed)).toEqual(['false', 'true']);
    buttons[0]?.listener();
    expect(panels['daily-chart']?.hidden).toBe(false);
    expect(panels['monthly-chart']?.hidden).toBe(true);
    expect(buttons.map((button) => button.pressed)).toEqual(['true', 'false']);
  });

  it.each(['<img src=x onerror=alert(1)>', '"</script><script>', '<&\'"'])(
    'escapes untrusted names and problems: %s',
    (attack) => {
      const html = renderDashboard(
        dashboardInput({
          months: [ledger({ env: attack, days: { '2026-12-03': { [attack]: { [attack]: usage } } } })],
          windows: [{ ...windowStatus, source: attack, window: attack }],
          budgets: [
            {
              source: attack,
              level: 'ok',
              spentUsd: 1,
              budgetUsd: 10,
              usedPercent: 10,
              elapsed: 0.5,
              projectedPercent: 20,
            },
          ],
          problems: [attack],
        }),
      );
      expect(html).not.toContain(attack);
      expect(html).not.toContain('<img');
      expect(html.match(/<script>/g)).toHaveLength(1);
      expect(html).toContain('&lt;');
    },
  );

  it('is self-contained, includes CSP, both accessible charts and every env', () => {
    const html = renderDashboard(dashboardInput({ months: [ledger(), ledger({ env: 'desktop' })] }));
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-");
    expect(html).not.toMatch(/https?:\/\/|\bsrc\s*=/i);
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('name="viewport"');
    expect(html.match(/<svg[^>]*role="img"[^>]*aria-label=/g)).toHaveLength(2);
    expect(html).toContain('90 days');
    expect(html).toContain('12 months');
    expect(html).toContain('laptop');
    expect(html).toContain('desktop');
    expect(html).toContain('scope="col"');
  });

  it('only shows the warning banner when a window or budget has warning level', () => {
    expect(renderDashboard(dashboardInput({ windows: [windowStatus] }))).not.toContain('role="alert"');
    expect(
      renderDashboard(dashboardInput({ windows: [{ ...windowStatus, level: 'warning', usedPercent: 90 }] })),
    ).toContain('role="alert"');
    expect(
      renderDashboard(
        dashboardInput({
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
        }),
      ),
    ).toContain('role="alert"');
  });

  it('shows projections, reset and stale states, zoned dates, models, costs and problems', () => {
    const html = renderDashboard(
      dashboardInput({
        months: [
          ledger({
            updatedAt: '2026-11-01T00:00:00Z',
            days: { '2026-12-03': { claude: { 'test-model': { ...usage, input: 1_200_000, events: 34_500 } } } },
          }),
        ],
        windows: [
          windowStatus,
          {
            ...windowStatus,
            window: '7d',
            level: 'reset',
            resetsAt: null,
            projectedPercent: null,
            unusedPercent: null,
          },
          { ...windowStatus, window: 'other', level: 'stale' },
        ],
        problems: ['A month could not be decrypted.'],
      }),
    );
    expect(html).toContain('on pace to leave 30% unused');
    expect(html).toContain('70%');
    expect(html).toContain('reset');
    expect(html).toContain('stale');
    expect(html).toContain('21:00');
    expect(html).toContain('00:00');
    expect(html).toContain('Asia/Tokyo');
    expect(html).toContain('test-model');
    expect(html).toContain('1.2M');
    expect(html).toContain('34.5k');
    expect(html).toContain('$1.50');
    expect(html).toContain('A month could not be decrypted.');
  });
});
