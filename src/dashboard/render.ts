import { isSafeDashboardHref } from '../core/rules.ts';
import { dayIn } from '../core/time.ts';
import { calendarChart, historyChart, historyLegend } from './charts.ts';
import { CLIENT_SCRIPT } from './client.ts';
import { formatCollectionTime } from './format.ts';
import { dateLabel, label, messages } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { PANELS } from './layout.ts';
import type { PanelId } from './layout.ts';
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
import { renderSessionTrace } from './session-trace.ts';
import { renderWorkResults } from './work-results.ts';

/** Three CLI-coloured strands tied by one band: the bundle the name refers to. */
function brandMark(): ViewNode {
  const strand = (d: string, stroke: string) =>
    h('path', { d, fill: 'none', stroke, 'stroke-width': 2, 'stroke-linecap': 'round' });
  return h('svg', { class: 'brand-mark', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, [
    strand('M7 3.5c2 5 2 12 0 17', '#d97757'),
    strand('M12 3v18', '#10a37f'),
    strand('M17 3.5c-2 5-2 12 0 17', '#3b82f6'),
    h('rect', { x: 5, y: 10.4, width: 14, height: 3.2, rx: 1.6, fill: 'currentColor' }),
  ]);
}

interface PanelOptions {
  readonly title: string;
  readonly titleId: string;
  readonly card?: boolean;
  readonly extraClass?: string;
  readonly tools?: readonly ViewNode[];
}

/** A movable, resizable dashboard panel; the client restores its saved order and width. */
function panel(input: DashboardInput, id: PanelId, options: PanelOptions, body: readonly ViewNode[]): ViewNode {
  const t = messages(input.lang);
  const { def, min } = PANELS[id];
  const { title, titleId } = options;
  const gripIcon = h(
    'svg',
    { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
    [5.5, 10.5].flatMap((cx) => [3.5, 8, 12.5].map((cy) => h('circle', { cx, cy, r: 1.3, fill: 'currentColor' }))),
  );
  const classes = ['panel', options.card === false ? 'panel-bare' : 'card', options.extraClass ?? ''];
  return h(
    'section',
    {
      class: classes.filter(Boolean).join(' '),
      'data-panel': id,
      'data-span': def,
      'data-span-min': min,
      'data-label': title,
      style: `--span:${def}`,
      'aria-labelledby': titleId,
    },
    [
      h('div', { class: 'panel-head' }, [
        h('h2', { id: titleId }, title),
        ...(options.tools ?? []),
        h(
          'button',
          {
            type: 'button',
            class: 'grip',
            'data-grip': '',
            'aria-label': label(t.movePanel, { panel: title }),
            'aria-describedby': 'layout-help',
            title: t.moveHelp,
          },
          [gripIcon],
        ),
      ]),
      ...body,
      h('span', {
        class: 'resize',
        'data-resize': '',
        role: 'slider',
        tabindex: 0,
        'aria-label': label(t.resizePanel, { panel: title }),
        'aria-orientation': 'horizontal',
        'aria-valuemin': min,
        'aria-valuemax': 12,
        'aria-valuenow': def,
        'aria-valuetext': label(t.panelWidth, { panel: title, span: def }),
      }),
    ],
  );
}

/** Screen-reader help and the live region, carrying translated templates for the fixed client. */
function layoutAnnouncer(input: DashboardInput): ViewNode[] {
  const t = messages(input.lang);
  return [
    h('p', { id: 'layout-help', class: 'sr-only' }, t.moveHelp),
    h('div', {
      id: 'layout-live',
      class: 'sr-only',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'true',
      'data-picked': t.panelPicked,
      'data-moved': t.panelMoved,
      'data-dropped': t.panelDropped,
      'data-cancelled': t.panelCancelled,
      'data-width': t.panelWidth,
      'data-size': t.panelSize,
      'data-reset': t.layoutResetDone,
    }),
  ];
}

function header(input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const ranges = RANGE_DAYS.map((days) =>
    h('button', { type: 'button', 'data-range': days, 'aria-pressed': String(days === 30) }, t[`range${days}`]),
  );
  const links = input.links?.filter(({ href }) => isSafeDashboardHref(href)) ?? [];
  if (input.sessionTrace && !links.some(({ label }) => label === 'Stratum')) {
    links.push({ label: 'Stratum', href: '#session-trace' });
  }
  const themeIcon = h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, [
    h('circle', { cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
    h('path', { d: 'M8 1.5a6.5 6.5 0 0 1 0 13z', fill: 'currentColor' }),
  ]);
  const resetIcon = h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' }, [
    h('path', {
      d: 'M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v3h3',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  ]);
  return h('header', { class: 'topbar' }, [
    h('div', { class: 'bar-in' }, [
      h('div', { class: 'brand' }, [
        h('h1', {}, [brandMark(), h('span', {}, 'tabane')]),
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
        h('button', { type: 'button', class: 'text-btn', id: 'layout-reset', title: t.layoutReset, disabled: '' }, [
          resetIcon,
          h('span', {}, t.layoutReset),
        ]),
        h('button', { type: 'button', class: 'icon-btn', id: 'theme', 'aria-label': t.theme, title: t.theme }, [
          themeIcon,
        ]),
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
    ...(input.missingProfiles ?? []).map(({ source, account }) => label(t.missingProfile, { source, account })),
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

function partialToday(input: DashboardInput): ViewNode[] {
  const t = messages(input.lang);
  const today = dayIn(new Date(input.generatedAt), input.timeZone);
  const missing = input.collection
    .filter(({ lastCollectedAt }) => dayIn(new Date(lastCollectedAt), input.timeZone) < today)
    .map(({ env, lastCollectedAt }) =>
      label(t.missingTodayEnv, {
        env,
        at: formatCollectionTime(lastCollectedAt, input.timeZone),
      }),
    );
  return missing.length === 0
    ? []
    : [h('p', { class: 'note' }, label(t.partialToday, { envs: missing.join(t.listSeparator) }))];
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
  return panel(
    input,
    'trend',
    {
      title: selected.title,
      titleId: 'bars-title',
      extraClass: 'chart',
      tools: [h('div', { class: 'seg', role: 'group', 'aria-label': t.group }, groups)],
    },
    [
      h('div', { id: 'bars-legend' }, [selected.charts.env.legend]),
      h('div', { class: 'scroll-x', id: 'bars', tabindex: 0, role: 'region', 'aria-labelledby': 'bars-title' }, [
        selected.charts.env.bars,
      ]),
      readout('bars', input),
    ],
  );
}

function historyAndShare(input: DashboardInput, selected: RangePresentation): ViewNode[] {
  const t = messages(input.lang);
  const history = historyChart(input.windows, input.lang, input.timeZone);
  return [
    panel(input, 'history', { title: t.weeklyHistory, titleId: 'cycles-title', extraClass: 'chart' }, [
      historyLegend(input.windows, input.lang),
      h('div', { class: 'scroll-x', id: 'cycles', tabindex: 0, role: 'region', 'aria-labelledby': 'cycles-title' }, [
        history,
      ]),
      readout('cycles', input, history.tag === 'svg'),
    ]),
    panel(input, 'share', { title: t.modelShare, titleId: 'share-title' }, [
      h('div', { id: 'share' }, [selected.share]),
    ]),
  ];
}

function activity(input: DashboardInput, calendar: CalendarView): ViewNode {
  const t = messages(input.lang);
  return panel(input, 'calendar', { title: t.calendar, titleId: 'cal-title', extraClass: 'chart' }, [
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
  const panels = [
    panel(input, 'limits', { title: t.accountsTitle, titleId: 'limits-title', card: false }, limits.content),
    panel(input, 'locations', { title: t.locations, titleId: 'locations-title' }, [
      h('div', { class: 'scroll-x', id: 'matrix', tabindex: 0, role: 'region', 'aria-label': t.locations }, [
        selected.matrix,
      ]),
    ]),
    ...(selected.workspaces === undefined
      ? []
      : [
          panel(input, 'workspaces', { title: t.herdrWorkspaces, titleId: 'herdr-workspaces-title' }, [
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
    panel(input, 'kpis', { title: t.summary, titleId: 'kpis-title', card: false }, [
      h('div', { id: 'kpis' }, [selected.kpis]),
      ...partialToday(input),
    ]),
    tokenTrend(input, selected),
    ...historyAndShare(input, selected),
    activity(input, view.calendar),
  ];
  const sections = [
    ...attention(input, limits.alerts, stopped.length),
    h('div', { class: 'panels', id: 'panels' }, panels),
    ...renderWorkResults(input),
    ...renderSessionTrace(input),
    ...problemsSection(input, stopped),
    ...layoutAnnouncer(input),
  ];
  const theme =
    input.defaultTheme === 'dark' || input.defaultTheme === 'light' ? ` data-theme="${input.defaultTheme}"` : '';
  const lang = input.lang === 'ja' ? 'ja' : 'en';
  const footer = h('footer', {}, [h('p', {}, t.footerApi), h('p', {}, t.footerNetwork), h('p', {}, t.layoutNote)]);
  return `<!doctype html><html lang="${lang}"${theme}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${META_CONTENT_SECURITY_POLICY}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><title>tabane</title><style>${DASHBOARD_STYLES}</style></head><body>${renderNode(header(input))}${renderNode(h('main', {}, sections))}${renderNode(footer)}<script type="application/json" id="tabane-data">${serializeData(dashboardPayload(data))}</script><script>${CLIENT_SCRIPT}</script></body></html>`;
}
