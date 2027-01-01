import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { accountWindows } from '../core/goals/accounts.ts';
import type { EnvironmentWorkResults } from '../core/work-results.ts';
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
  it('localizes work results and marks them stale only after 26 hours', () => {
    const results = {
      schema: 'tabane-work-results/v1',
      generatedAt: '2026-12-02T10:00:00Z',
      days: 7,
      projects: [
        {
          id: 'project-a',
          done: 1,
          failed: 0,
          rejected: 0,
          waiting: { merge: 0, proposals: 0, attention: 0 },
          recent: [],
        },
      ],
    } as const;
    const html = renderDashboard(
      dashboardInput({
        lang: 'ja',
        workResults: [
          { env: 'env-a', results },
          { env: 'env-b', results: { ...results, generatedAt: '2026-12-02T09:59:59Z' } },
        ],
      }),
    );
    expect(html).toContain('作業の結果（プロジェクトごと）');
    expect(html).toContain('直近7日間');
    expect(html.match(/class="badge stale"/g)).toHaveLength(1);
    expect(html).toMatch(/<th scope="row">env-b<\/th>(?:(?!<\/tr>)[\s\S])*?class="badge stale"/);
  });

  it('counts a project repeated inside one snapshot once and still adds it across environments', () => {
    const project = {
      id: 'project-a',
      done: 3,
      failed: 0,
      rejected: 0,
      waiting: { merge: 0, proposals: 0, attention: 0 },
      recent: [{ id: 1, title: 'task-a', status: 'done' as const, finishedAt: '2026-12-03T11:00:00Z' }],
    };
    const snapshot = { schema: 'tabane-work-results/v1' as const, generatedAt: '2026-12-03T12:00:00Z', days: 7 };
    function doneCells(workResults: readonly EnvironmentWorkResults[]) {
      const html = renderDashboard(dashboardInput({ workResults }));
      const section = /<section id="work-results"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
      const tables = [...section.matchAll(/<tbody>[\s\S]*?<\/tbody>/g)].map((body) =>
        [...body[0].matchAll(/<tr>(?:(?!<\/tr>)[\s\S])*?<td class="n num">(\d+)<\/td>/g)].map((row) => row[1]),
      );
      return { tables, tasks: section.match(/>task-a</g)?.length ?? 0 };
    }

    const repeated = { ...snapshot, projects: [project, project] };
    expect(doneCells([{ env: 'env-a', results: repeated }])).toEqual({ tables: [['3'], ['3']], tasks: 1 });
    expect(
      doneCells([
        { env: 'env-a', results: repeated },
        { env: 'env-b', results: { ...snapshot, projects: [project] } },
      ]),
    ).toEqual({ tables: [['6'], ['3', '3']], tasks: 2 });
  });

  it('keeps idle projects compact through 26 hours and flags only stale environments after that', () => {
    const results = {
      schema: 'tabane-work-results/v1',
      generatedAt: '2026-12-02T10:00:00Z',
      days: 7,
      projects: [
        {
          id: 'sample',
          done: 0,
          failed: 0,
          rejected: 0,
          waiting: { merge: 0, proposals: 0, attention: 0 },
          recent: [],
        },
      ],
    } as const;
    const fresh = { env: 'env-a', results };
    const compact = renderDashboard(dashboardInput({ workResults: [fresh] }));
    expect(compact).toContain('No activity: sample');
    expect(compact).not.toContain('id="work-project-sample"');

    const stale = { env: 'env-b', results: { ...results, generatedAt: '2026-12-01T12:00:00Z' } };
    const html = renderDashboard(dashboardInput({ workResults: [fresh, stale] }));
    const section = /<section id="work-results"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
    expect(section).not.toContain('No activity: sample');
    expect(section).toContain('<th scope="row">env-a</th>');
    expect(section.match(/class="badge stale"/g)).toHaveLength(1);
    expect(section).toMatch(/<th scope="row">env-b<\/th>(?:(?!<\/tr>)[\s\S])*?class="badge stale"/);
    expect(section).toContain('<time datetime="2026-12-01T12:00:00Z">2026-12-01 21:00</time>');
  });

  it('merges recent project tasks newest first with their env and shows each snapshot’s day span', () => {
    const empty = {
      id: 'project-a',
      done: 0,
      failed: 0,
      rejected: 0,
      waiting: { merge: 0, proposals: 0, attention: 0 },
      recent: [],
    };
    const generatedAt = '2026-12-03T12:00:00Z';
    function snapshot(days: number, offset: number, idle: string) {
      return {
        schema: 'tabane-work-results/v1' as const,
        generatedAt,
        days,
        projects: [
          {
            ...empty,
            recent: Array.from({ length: 11 }, (_, id) => {
              const minute = id * 2 + offset;
              return {
                id,
                title: `task-${minute}`,
                status: 'done' as const,
                finishedAt: new Date(Date.parse(generatedAt) - minute * 60_000).toISOString(),
              };
            }),
          },
          { ...empty, id: idle },
        ],
      };
    }
    const html = renderDashboard(
      dashboardInput({
        workResults: [
          { env: 'env-a', results: snapshot(7, 0, 'project-b') },
          { env: 'env-b', results: snapshot(30, 1, 'project-c') },
        ],
      }),
    );
    const section = /<section id="work-results"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
    expect(section.match(/<article /g)).toHaveLength(1);
    expect(section).toContain('Total (Last 7 days)');
    expect(section).toContain('Total (Last 30 days)');
    expect(section).toContain('No activity: project-b, project-c');
    expect(section).toMatch(/>env-a<[^]*?Last 7 days[^]*?>env-b<[^]*?Last 30 days/);
    const recent = /<ul class="work-recent">[\s\S]*?<\/ul>/.exec(section)?.[0] ?? '';
    expect(
      [...recent.matchAll(/>task-(\d+)<[^]*?>(env-[ab]):(\d+) · /g)].map((match) => [match[1], match[2], match[3]]),
    ).toEqual(
      Array.from({ length: 20 }, (_, minute) => [
        String(minute),
        minute % 2 === 0 ? 'env-a' : 'env-b',
        String(Math.floor(minute / 2)),
      ]),
    );
  });

  it.each([
    [
      'en',
      'No collection has arrived today from: env-a (last 2026-12-03 23:59). Today’s totals are partial.',
      'Unknown',
      'Check that this profile is signed in.',
    ],
    [
      'ja',
      '今日の記録がまだ届いていない環境: env-a（最終 2026-12-03 23:59）。今日の合計は途中の値です。',
      '不明',
      'このプロファイルのサインインを確認してください。',
    ],
  ] as const)(
    'shows a partial-day note in %s and the collector version in the locations matrix',
    (lang, note, unknown, signIn) => {
      const current = ledger({ env: 'env-b', lastCollectedAt: '2026-12-03T15:00:00Z' });
      const input = dashboardInput({
        lang,
        timeZone: 'Asia/Tokyo',
        generatedAt: '2026-12-03T15:01:00Z',
        months: [
          ledger({ env: 'env-a', lastCollectedAt: '2026-12-03T14:59:00Z', collectorVersion: '0.7.0+abcdef0' }),
          current,
        ],
        missingProfiles: [{ source: 'agy', account: 'account-a' }],
      });
      const html = renderDashboard(input).split('<script')[0] ?? '';
      const matrix = /<table class="matrix-table">[\s\S]*?<\/table>/.exec(html)?.[0];
      expect(matrix).toContain('(0.7.0+abcdef0)');
      expect(matrix).toContain(`(${unknown})`);
      expect(html).toMatch(/id="kpis"[\s\S]*?<p class="note">/);
      expect(html.split(note)).toHaveLength(2);
      expect(html).toContain('agy / account-a');
      expect(html).toContain(signIn);
      expect(
        renderDashboard(
          dashboardInput({
            ...input,
            months: [current],
            collection: input.collection.filter(({ env }) => env === 'env-b'),
          }),
        ),
      ).not.toContain(note);
    },
  );
  it('renders the default range without JavaScript and keeps the dashboard section order', () => {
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
    expect(staticHtml).toContain('20% left');
    expect(staticHtml).toContain('80% used');
    expect(staticHtml).toMatch(/aria-labelledby="bars-title"[\s\S]*data-group="env"/);
    expect(staticHtml.split('</header>')[0]).not.toContain('data-group');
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
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|fetch\(|sessionStorage|cookie|eval\(/i);
    // The browser-only panel layout is the one stored value, under one fixed key.
    expect(script.match(/localStorage/g)).toHaveLength(1);
    expect(script.match(/\.setItem\(/g)).toHaveLength(1);
    expect(script).toContain("KEY = 'tabane.layout.v1'");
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
  it.each(['en', 'ja'] as const)(
    'renders movable, resizable panels with %s keyboard help and announcements',
    (lang) => {
      const html = renderDashboard(populated(lang));
      const panels = [
        ...html.matchAll(/<section class="panel[^"]*" data-panel="([a-z]+)" data-span="(\d+)" data-span-min="(\d+)"/g),
      ];
      expect(panels.map(([, id]) => id)).toEqual([
        'limits',
        'locations',
        'kpis',
        'trend',
        'history',
        'share',
        'calendar',
      ]);
      expect(panels.map(([, , span]) => Number(span))).toEqual([12, 12, 12, 12, 7, 5, 12]);
      expect(html.match(/class="grip" data-grip=""/g)).toHaveLength(7);
      expect(html.match(/role="slider"/g)).toHaveLength(7);
      expect(html).toContain('aria-valuemin="4" aria-valuemax="12" aria-valuenow="7"');
      expect(html).toContain('id="layout-reset"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain(lang === 'ja' ? 'パネルを移動：週の枠の推移' : 'Move panel: Weekly-window history');
      expect(html).toContain(lang === 'ja' ? 'data-picked="{panel}をつかみました' : 'data-picked="{panel} picked up');
      expect(html).toContain(lang === 'ja' ? '配置を元に戻す' : 'Reset layout');
    },
  );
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
    [81, 90, 'ok'],
    [80, 90, 'warn'],
    [75, 80, 'crit'],
    [null, 90, 'ok'],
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

  it.each(['system', 'dark', 'light'] as const)(
    'renders the %s theme on initial load and safe escaped navigation',
    (defaultTheme) => {
      const html = renderDashboard(
        dashboardInput({
          defaultTheme,
          links: [
            { label: '<Overview> & "Reports"', href: '/overview?a=1&name="<report>"' },
            { label: 'Help', href: 'https://example.invalid/help' },
            { label: 'Unsafe', href: 'javascript:alert(1)' },
            { label: 'Unsafe', href: '//example.invalid' },
          ],
        }),
      );
      expect(html).toContain(
        defaultTheme === 'system' ? '<html lang="en">' : `<html lang="en" data-theme="${defaultTheme}">`,
      );
      expect(html).toContain('<nav aria-label="Related links">');
      expect(html).toContain(
        'href="/overview?a=1&amp;name=&quot;&lt;report&gt;&quot;">&lt;Overview&gt; &amp; &quot;Reports&quot;',
      );
      expect(html).toContain('href="https://example.invalid/help">Help');
      expect(html).not.toContain('>Unsafe<');
      expect(html).not.toMatch(/rel="(?:preconnect|prefetch|prerender)|<img|<iframe/i);
    },
  );

  it('summarizes active alerts, stopped collectors and storage problems only when needed', () => {
    const input = populated();
    const base = input.windows[0]!;
    const alertOnly = renderDashboard(input);
    expect(alertOnly).toContain('Accounts near a limit: 1');
    expect(alertOnly).not.toContain('href="#problems"');
    const html = renderDashboard({
      ...input,
      windows: [base, { ...base, source: 'codex', usedPercent: 96, level: 'stale', stale: true }],
      collection: [{ env: 'node-a', lastCollectedAt: '2026-12-01T12:00:00Z', stale: true, source: 'updatedAt' }],
      problems: ['Storage warning'],
    });
    expect(html).toContain('<main><aside id="attention"');
    expect(html).toContain('Accounts near a limit: 1');
    expect(html).toContain('Stopped collectors: 1');
    expect(html).toContain('Storage problems: 1');
    expect(html).toContain('href="#problems"');
    const healthy = renderDashboard({ ...input, windows: [{ ...base, usedPercent: 10 }] });
    expect(healthy).not.toContain('id="attention"');
    expect(healthy).not.toContain('<nav');
  });
});

function quotaCards(html: string): string[] {
  return [...html.matchAll(/<article class="card lim-card"[\s\S]*?<\/article>/g)].map(([card]) => card);
}

it.each([
  ['en', 'laptop (account name unreported)', 'All accounts'],
  ['ja', 'laptop（アカウント名の報告なし）', 'アカウント合算'],
] as const)(
  'identifies every remaining resource in %s, including a lone unlabelled account',
  (lang, unnamed, total) => {
    const input = populated(lang);
    const base = input.windows[0]!;
    const cards = quotaCards(
      renderDashboard({
        ...input,
        windows: [base, { ...base, source: 'codex', accountLabel: 'profile-a' }],
        budgets: [
          {
            source: 'openrouter',
            level: 'ok',
            spentUsd: 1,
            budgetUsd: 10,
            usedPercent: 10,
            elapsed: 0.5,
            projectedPercent: 20,
          },
        ],
      }),
    );
    expect(cards).toHaveLength(3);
    for (const [index, name] of [unnamed, 'profile-a', total].entries()) {
      expect(cards[index]).toContain(`<span class="limit-account">${name}</span></h3>`);
    }
  },
);

it('shows a candidate alongside its collection locations in both cards and history', () => {
  const input = populated('ja');
  const base = input.windows[0]!;
  const html = renderDashboard({
    ...input,
    windows: [{ ...base, accountCandidate: 'profile-a', envs: ['laptop', 'workstation'] }],
  });
  const label = 'profile-a（候補、laptop / workstation）';
  expect(quotaCards(html)[0]).toContain(`<span class="limit-account">${label}</span>`);
  expect(html).toContain(`Claude · ${label}`);
});

it('pairs named windows by source and label, counting the paired alert only once', () => {
  const input = populated();
  const base = input.windows[0]!;
  const html = renderDashboard({
    ...input,
    windows: [
      { ...base, source: 'codex', accountLabel: 'profile-a', window: '5h', usedPercent: 37 },
      { ...base, accountLabel: 'profile-b', account: 1, accounts: 2, usedPercent: 41 },
      { ...base, accountLabel: 'profile-a', window: '5h', usedPercent: 95, envs: ['node-a'] },
      { ...base, accountLabel: 'profile-a', account: 2, accounts: 2, usedPercent: 91 },
    ],
  });
  const cards = quotaCards(html);
  expect(cards).toHaveLength(3);
  expect(cards[0]).toContain('>profile-a</span>');
  expect(cards[0]).toContain('9% left');
  expect(cards[0]).toContain('91% used');
  expect(cards[0]).toContain('5h</b>');
  expect(cards[0]).toContain('<span class="short-account">profile-a</span>');
  expect(cards[0]).toContain('5% left');
  expect(cards[0]).toContain('95% used');
  expect(cards[1]).toContain('>profile-b</span>');
  expect(cards[1]).not.toContain('short-gauge');
  expect(cards[2]).toContain('data-source="codex"');
  expect(html).toContain('Accounts near a limit: 1');
  expect(html).toContain('>All (3)</button>');
  expect(html).toContain('data-source-filter="claude" aria-pressed="false">Claude (2)');
  expect(html).toContain('data-source-filter="codex" aria-pressed="false">Codex (1)');
});

it('pairs unlabelled short windows only with a unique weekly account', () => {
  const input = populated('ja');
  const base = { ...input.windows[0]!, accounts: 2 };
  const a = { ...base, account: 1, usedPercent: 10.2, envs: ['node-a', 'node-b'] };
  const b = { ...base, account: 2, usedPercent: 64, envs: ['node-b', 'node-c'] };
  const short = { ...base, window: '5h', account: 2, usedPercent: 5 };
  const html = renderDashboard({
    ...input,
    windows: [
      b,
      { ...short, envs: ['node-a'] },
      a,
      { ...short, envs: ['node-b'], usedPercent: 32 },
      { ...short, envs: ['node-a', 'node-c'], usedPercent: 42 },
    ],
  });
  const cards = quotaCards(html);
  expect(cards).toHaveLength(4);
  expect(cards[0]).toContain('アカウント1/2');
  expect(cards[0]).toContain('残り 89.8%');
  expect(cards[0]).toContain('使用 10.2%');
  expect(cards[0]).toContain('5時間</b>');
  expect(cards[0]).toContain('<span class="short-account">アカウント1/2（node-a / node-b、名前の報告なし）</span>');
  expect(cards[0]).toContain('使用 5%');
  expect(cards[1]).toContain('アカウント2/2');
  expect(cards.slice(1).every((card) => !card.includes('short-gauge'))).toBe(true);
  expect(html).toContain('Claude (4)');

  const single = quotaCards(
    renderDashboard({ ...input, windows: [a, { ...short, envs: ['node-c'], level: 'reset', usedPercent: 0 }] }),
  );
  expect(single).toHaveLength(1);
  expect(single[0]).toContain('リセット済み');
});

it('shows a provider filter for different named accounts even when they report different windows', () => {
  const input = populated();
  const base = input.windows[0]!;
  const html = renderDashboard({
    ...input,
    windows: [
      { ...base, accountLabel: 'profile-a' },
      { ...base, accountLabel: 'profile-b', window: '5h' },
    ],
  });
  expect(quotaCards(html)).toHaveLength(2);
  expect(html).toContain('data-source-filter="claude" aria-pressed="false">Claude (2)');
});

it('folds the third-party windows of a named account into its standard weekly card', () => {
  const input = populated('ja');
  const base = { ...input.windows[0]!, source: 'agy', accountLabel: 'profile-a', envs: ['node-a'] };
  const thirdParty = { ...base, envs: ['node-b'], observingEnv: 'node-b', usedPercent: 0, resetsAt: null };
  const windows = [
    { ...thirdParty, window: '3p-5h' },
    { ...thirdParty, window: '3p-7d', stale: true, level: 'stale' as const },
    { ...base, window: '5h', usedPercent: 12 },
    { ...base, usedPercent: 51.9 },
  ];
  const html = renderDashboard({ ...input, windows });
  const cards = quotaCards(html);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toContain('使用 51.9%');
  expect([...cards[0]!.matchAll(/<div class="short-gauge">.*?<b>(.*?)<\/b>/g)].map(([, name]) => name)).toEqual([
    '5時間',
    '3p-7d',
    '3p-5h',
  ]);
  expect(cards[0]).toContain('badge status ok');
  for (const env of ['node-a', 'node-b']) expect(cards[0]).toContain(`<span>${env}</span>`);

  // Without a standard weekly card for the same name, the third-party week keeps its own card.
  const others = quotaCards(
    renderDashboard({
      ...input,
      windows: [
        ...windows.slice(0, 2),
        { ...base, accountLabel: 'profile-b' },
        { ...input.windows[0]!, source: 'agy' },
      ],
    }),
  );
  expect(others).toHaveLength(3);
  expect(others.filter((card) => card.includes('short-gauge'))).toHaveLength(1);
});
