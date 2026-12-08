import { isSafeDashboardHref } from '../core/rules.ts';
import { calendarChart, historyChart, historyLegend } from './charts.ts';
import { CLIENT_SCRIPT } from './client.ts';
import { formatCollectionTime } from './format.ts';
import { dateLabel, label, messages } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { renderLimits } from './limits.ts';
import { h, renderNode, serializeData } from './nodes.ts';
import type { ViewNode } from './nodes.ts';
import { META_CONTENT_SECURITY_POLICY } from './policy.ts';
import { dashboardPayload, prepareDashboard } from './presentation.ts';
import type { RangePresentation } from './presentation.ts';
import { DASHBOARD_STYLES } from './styles.ts';
import type { CalendarView } from './types.ts';
import { RANGE_DAYS } from './types.ts';
import { buildDashboardView } from './view.ts';

function header(input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const ranges = RANGE_DAYS.map((days) =>
    h('button', { type: 'button', 'data-range': days, 'aria-pressed': String(days === 30) }, t[`range${days}`]),
  );
  const links = input.links?.filter(({ href }) => isSafeDashboardHref(href)) ?? [];
  const themeIcon = h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, [
    h('circle', { cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
    h('path', { d: 'M8 1.5a6.5 6.5 0 0 1 0 13z', fill: 'currentColor' }),
  ]);
  return h('header', { class: 'topbar' }, [
    h('div', { class: 'bar-in' }, [
      h('div', { class: 'brand' }, [
        h('h1', {}, 'tabane'),
        h(
          'time',
          { datetime: input.generatedAt },
          label(t.generated, { at: dateLabel(input.generatedAt, input.timeZone, input.lang), zone: input.timeZone }),
        ),
      ]),
      ...(links.length === 0
        ? []
        : [
            h(
              'nav',
              { 'aria-label': t.links },
              links.map(({ label, href }) => h('a', { href }, label)),
            ),
          ]),
      h('div', { class: 'bar-controls' }, [
        h('div', { class: 'seg', role: 'group', 'aria-label': t.range }, ranges),
        h('button', { type: 'button', class: 'icon-btn', id: 'theme', 'aria-label': t.theme }, [themeIcon]),
      ]),
    ]),
  ]);
}

function attention(input: DashboardInput, alerts: number, stopped: number): ViewNode[] {
  const t = messages(input.lang);
  const storage = input.problems.length;
  if (alerts + stopped + storage === 0) return [];
  return [
    h('aside', { id: 'attention', 'aria-label': t.attention }, [
      h('strong', {}, t.attention),
      ...(
        [
          [t.accountAlerts, alerts],
          [t.stoppedCollectors, stopped],
          [t.storageProblems, storage],
        ] as const
      )
        .filter(([, n]) => n > 0)
        .map(([text, n]) => h('span', {}, label(text, { n }))),
      ...(stopped + storage > 0 ? [h('a', { href: '#problems' }, t.problems)] : []),
    ]),
  ];
}

function problemsSection(input: DashboardInput, stopped: DashboardInput['collection']): ViewNode[] {
  const t = messages(input.lang);
  const now = Date.parse(input.generatedAt);
  const problems = [
    ...input.problems,
    ...stopped.map(({ env, lastCollectedAt }) =>
      label(t.collectionProblem, {
        env,
        hours: Math.floor((now - Date.parse(lastCollectedAt)) / 3600000),
        at: formatCollectionTime(lastCollectedAt, input.timeZone),
      }),
    ),
  ];
  return problems.length === 0
    ? []
    : [
        h('section', { class: 'card', id: 'problems', 'aria-labelledby': 'problems-title' }, [
          h('h2', { id: 'problems-title' }, t.problems),
          h(
            'ul',
            {},
            problems.map((problem) => h('li', {}, problem)),
          ),
        ]),
      ];
}

function readout(id: string, input: DashboardInput, hint = true): ViewNode {
  return h(
    'p',
    { class: 'chart-readout', id: `${id}-tip`, 'aria-live': 'polite', 'aria-atomic': 'true' },
    hint ? messages(input.lang).chartHint : '',
  );
}

function tokenTrend(input: DashboardInput, selected: RangePresentation): ViewNode {
  const t = messages(input.lang);
  const groups = (['env', 'source', 'model'] as const).map((group) =>
    h('button', { type: 'button', 'data-group': group, 'aria-pressed': String(group === 'env') }, t[group]),
  );
  return h('section', { class: 'card chart', 'aria-labelledby': 'bars-title' }, [
    h('div', { class: 'chart-head' }, [
      h('h2', { id: 'bars-title' }, selected.title),
      h('div', { class: 'seg', role: 'group', 'aria-label': t.group }, groups),
    ]),
    h('div', { id: 'bars-legend' }, [selected.charts.env.legend]),
    h('div', { class: 'scroll-x', id: 'bars', tabindex: 0, role: 'region', 'aria-labelledby': 'bars-title' }, [
      selected.charts.env.bars,
    ]),
    readout('bars', input),
  ]);
}

function historyAndShare(input: DashboardInput, selected: RangePresentation): ViewNode {
  const t = messages(input.lang);
  const history = historyChart(input.windows, input.lang, input.timeZone);
  return h('div', { class: 'two' }, [
    h('section', { class: 'card chart', 'aria-labelledby': 'cycles-title' }, [
      h('h2', { id: 'cycles-title' }, t.weeklyHistory),
      historyLegend(input.windows, input.lang),
      h('div', { class: 'scroll-x', id: 'cycles', tabindex: 0, role: 'region', 'aria-labelledby': 'cycles-title' }, [
        history,
      ]),
      readout('cycles', input, history.tag === 'svg'),
    ]),
    h('section', { class: 'card', 'aria-labelledby': 'share-title' }, [
      h('h2', { id: 'share-title' }, t.modelShare),
      h('div', { id: 'share' }, [selected.share]),
    ]),
  ]);
}

function activity(input: DashboardInput, calendar: CalendarView): ViewNode {
  const t = messages(input.lang);
  return h('section', { class: 'card chart', 'aria-labelledby': 'cal-title' }, [
    h('h2', { id: 'cal-title' }, t.calendar),
    h('div', { class: 'scroll-x', id: 'cal', tabindex: 0, role: 'region', 'aria-labelledby': 'cal-title' }, [
      calendarChart(calendar, input.lang),
    ]),
    readout('cal', input),
    h(
      'div',
      { class: 'cal-meta' },
      (['daysUsed', 'currentStreak', 'longestStreak'] as const).map((key) =>
        h('span', {}, [
          h('span', {}, `${t[key]} `),
          h('b', { class: 'num' }, String(calendar[key])),
          h('span', {}, ` ${t.daysUnit}`),
        ]),
      ),
    ),
  ]);
}

/** Renders a self-contained, bilingual dashboard with a static default view and safe selection data. */
export function renderDashboard(input: DashboardInput): string {
  const t = messages(input.lang);
  const view = buildDashboardView(input);
  const data = prepareDashboard(input, view);
  const selected = data.ranges[30];
  const limits = renderLimits(input);
  const stopped = input.collection.filter(({ stale }) => stale);
  const sections = [
    ...attention(input, limits.alerts, stopped.length),
    limits.section,
    h('section', { class: 'card', 'aria-labelledby': 'locations-title' }, [
      h('h2', { id: 'locations-title' }, t.locations),
      h('div', { class: 'scroll-x', id: 'matrix', tabindex: 0, role: 'region', 'aria-label': t.locations }, [
        selected.matrix,
      ]),
    ]),
    ...(selected.workspaces === undefined
      ? []
      : [
          h('section', { class: 'card', 'aria-labelledby': 'herdr-workspaces-title' }, [
            h('h2', { id: 'herdr-workspaces-title' }, t.herdrWorkspaces),
            h('p', { class: 'note' }, t.herdrExperimental),
            h(
              'div',
              {
                class: 'scroll-x',
                id: 'herdr-workspaces',
                tabindex: 0,
                role: 'region',
                'aria-label': t.herdrWorkspaces,
              },
              [selected.workspaces],
            ),
          ]),
        ]),
    h('section', { id: 'kpis', 'aria-label': t.tokens }, [selected.kpis]),
    tokenTrend(input, selected),
    historyAndShare(input, selected),
    activity(input, view.calendar),
    ...problemsSection(input, stopped),
  ];
  const theme =
    input.defaultTheme === 'dark' || input.defaultTheme === 'light' ? ` data-theme="${input.defaultTheme}"` : '';
  const lang = input.lang === 'ja' ? 'ja' : 'en';
  const footer = h('footer', {}, [h('p', {}, t.footerApi), h('p', {}, t.footerNetwork)]);
  return `<!doctype html><html lang="${lang}"${theme}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${META_CONTENT_SECURITY_POLICY}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><title>tabane</title><style>${DASHBOARD_STYLES}</style></head><body>${renderNode(header(input))}${renderNode(h('main', {}, sections))}${renderNode(footer)}<script type="application/json" id="tabane-data">${serializeData(dashboardPayload(data))}</script><script>${CLIENT_SCRIPT}</script></body></html>`;
}
