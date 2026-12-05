import type { AccountWindow } from '../core/goals/accounts.ts';
import type { BudgetStatus } from '../core/goals/budgets.ts';
import { calendarChart, historyChart } from './charts.ts';
import { CLIENT_SCRIPT } from './client.ts';
import { compareSources, seriesColor } from './colors.ts';
import { formatCollectionTime, formatNumber, formatUsd } from './format.ts';
import { ageLabel, dateLabel, label, messages, resetLabel, sourceLabel, windowLabel } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { h, renderNode, serializeData } from './nodes.ts';
import type { ViewNode } from './nodes.ts';
import { META_CONTENT_SECURITY_POLICY } from './policy.ts';
import { prepareDashboard } from './presentation.ts';
import { DASHBOARD_STYLES } from './styles.ts';
import { buildDashboardView } from './view.ts';
import { RANGE_DAYS } from './types.ts';

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

function header(input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const ranges = RANGE_DAYS.map((days) =>
    h('button', { type: 'button', 'data-range': days, 'aria-pressed': String(days === 30) }, t[`range${days}`]),
  );
  const groups = (['env', 'source', 'model'] as const).map((group) =>
    h('button', { type: 'button', 'data-group': group, 'aria-pressed': String(group === 'env') }, t[group]),
  );
  const themeIcon = h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' }, [
    h('circle', { cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
    h('path', { d: 'M8 1.5a6.5 6.5 0 0 1 0 13z', fill: 'currentColor' }),
  ]);
  return h('header', {}, [
    h('div', { class: 'bar-in' }, [
      h('div', { class: 'brand' }, [
        h('h1', {}, 'tabane'),
        h(
          'span',
          {},
          label(t.generated, { at: dateLabel(input.generatedAt, input.timeZone, input.lang), zone: input.timeZone }),
        ),
      ]),
      h('div', { class: 'seg', role: 'group', 'aria-label': t.range }, ranges),
      h('div', { class: 'seg', role: 'group', 'aria-label': t.group }, groups),
      h('button', { type: 'button', class: 'icon-btn', id: 'theme', 'aria-label': t.theme }, [themeIcon]),
    ]),
  ]);
}

function limitCard(account: AccountWindow, input: DashboardInput): ViewNode {
  const t = messages(input.lang),
    known = account.usedPercent !== null;
  const severity =
    account.usedPercent === null
      ? ''
      : account.usedPercent >= input.warnPercent
        ? 'crit'
        : input.cautionPercent !== null && account.usedPercent >= input.cautionPercent
          ? 'warn'
          : '';
  const state =
    account.level === 'reset'
      ? t.reset
      : account.stale
        ? t.stale
        : severity === 'crit'
          ? t.critical
          : severity === 'warn'
            ? t.warning
            : t.ok;
  const accountName =
    account.accounts > 1 ? ` · ${label(t.account, { n: account.account, total: account.accounts })}` : '';
  const title = `${sourceLabel(account.source, input.lang)} · ${windowLabel(account.window, input.lang)}${accountName}`;
  const track = known
    ? [
        h('div', { class: `fill ${severity}`, style: `width:${clamp(account.usedPercent)}%` }),
        ...(account.elapsed === null
          ? []
          : [h('div', { class: 'pace', style: `left:calc(${clamp(account.elapsed * 100)}% - 1px)` })]),
      ]
    : [];
  const projected =
    account.projectedPercent === null
      ? ''
      : account.projectedPercent > 100
        ? t.ahead
        : label(t.projected, { n: Math.round(account.projectedPercent) });
  const meta = known
    ? `${resetLabel(account.resetsAt, input.generatedAt, input.lang)} (${dateLabel(account.resetsAt, input.timeZone, input.lang)})`
    : t.notReported;
  const envs = account.envs.map((env) =>
    h('span', {}, [
      h('i', {
        class: 'env-dot',
        style: `background:${seriesColor(
          env,
          input.months.map((month) => month.env),
        )}`,
        'aria-hidden': 'true',
      }),
      h('span', {}, env),
    ]),
  );
  return h('article', { class: 'card lim-card' }, [
    h('div', { class: `lim ${known ? '' : 'unknown'}` }, [
      h('div', { class: 'lim-label' }, [
        h('i', {
          class: 'cli-chip',
          style: `background:${seriesColor(
            account.source,
            input.windows.map((item) => item.source),
            true,
          )}`,
          'aria-hidden': 'true',
        }),
        h('span', {}, title),
      ]),
      h(
        'div',
        { class: 'lim-pct num' },
        known
          ? [
              h('span', {}, formatNumber(account.usedPercent)),
              h('small', {}, '%'),
              h('span', { class: account.level === 'reset' ? 'badge' : 'sr-only' }, state),
            ]
          : t.unknown,
      ),
      h('div', { class: 'track', title: t.elapsed }, track),
      h('div', { class: 'lim-meta' }, [
        h('span', {}, meta),
        h(
          'span',
          { class: account.projectedPercent !== null && account.projectedPercent > 100 ? 'ahead' : '' },
          projected,
        ),
      ]),
      ...(account.unusedPercent !== null && account.unusedPercent > 0
        ? [h('div', { class: 'lim-meta' }, label(t.unused, { n: Math.round(account.unusedPercent) }))]
        : []),
    ]),
    h('div', { class: 'lim-src' }, [
      ...(account.stale ? [h('span', { class: 'badge stale' }, t.stale)] : []),
      h(
        'span',
        {},
        label(t.observed, {
          env: account.observingEnv,
          ago: ageLabel(account.observedAt, input.generatedAt, input.lang),
        }),
      ),
      h('span', {}, t.sharedLocations),
      h('span', { class: 'envs' }, envs),
    ]),
  ]);
}

function budgetCard(budget: BudgetStatus, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const severity =
    budget.usedPercent >= input.warnPercent
      ? 'crit'
      : input.cautionPercent !== null && budget.usedPercent >= input.cautionPercent
        ? 'warn'
        : '';
  const projected =
    budget.projectedPercent === null ? t.unknown : label(t.projected, { n: Math.round(budget.projectedPercent) });
  return h('article', { class: 'card lim-card' }, [
    h('div', { class: 'lim' }, [
      h('div', { class: 'lim-label' }, `${sourceLabel(budget.source, input.lang)} · ${t.budgets}`),
      h('div', { class: 'lim-pct num' }, `${formatNumber(budget.usedPercent)}%`),
      h('div', { class: 'track' }, [
        h('div', { class: `fill ${severity}`, style: `width:${clamp(budget.usedPercent)}%` }),
        h('div', { class: 'pace', style: `left:calc(${clamp(budget.elapsed * 100)}% - 1px)` }),
      ]),
      h('div', { class: 'lim-meta' }, [
        h('span', {}, `${formatUsd(budget.spentUsd)} / ${formatUsd(budget.budgetUsd)}`),
        h('span', {}, projected),
      ]),
    ]),
  ]);
}

function collectionProblems(input: DashboardInput): readonly string[] {
  const { collectionProblem } = messages(input.lang);
  const now = Date.parse(input.generatedAt);
  return input.collection
    .filter(({ stale }) => stale)
    .map(({ env, lastCollectedAt }) =>
      label(collectionProblem, {
        env,
        hours: Math.floor((now - Date.parse(lastCollectedAt)) / (60 * 60 * 1000)),
        at: formatCollectionTime(lastCollectedAt, input.timeZone),
      }),
    );
}

/** Renders a self-contained, bilingual dashboard with a static default view and safe selection data. */
export function renderDashboard(input: DashboardInput): string {
  const t = messages(input.lang),
    view = buildDashboardView(input),
    data = prepareDashboard(input, view),
    selected = data.ranges[30];
  const limits = [
    ...input.windows.map((account) => limitCard(account, input)),
    ...input.budgets.map((budget) => budgetCard(budget, input)),
  ];
  const problems = [...input.problems, ...collectionProblems(input)];
  const sections = [
    h('section', {}, [
      h('div', { class: 'chart-head' }, [h('h2', {}, t.accountsTitle), h('span', { class: 'note' }, t.accountsNote)]),
      h('div', { class: 'grid', id: 'limits' }, limits.length > 0 ? limits : [h('p', { class: 'note' }, t.noData)]),
    ]),
    h('section', { class: 'card' }, [
      h('h2', {}, t.locations),
      h('div', { class: 'scroll-x', id: 'matrix', tabindex: 0, role: 'region', 'aria-label': t.locations }, [
        selected.matrix,
      ]),
    ]),
    h('section', { id: 'kpis', 'aria-label': t.tokens }, [selected.kpis]),
    h('section', { class: 'card' }, [
      h('div', { class: 'chart-head' }, [
        h('h2', { id: 'bars-title' }, selected.title),
        h('div', { id: 'bars-legend' }, [selected.charts.env.legend]),
      ]),
      h('div', { class: 'scroll-x', id: 'bars', tabindex: 0 }, [selected.charts.env.bars]),
    ]),
    h('section', { class: 'two' }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'chart-head' }, [
          h('h2', {}, t.weeklyHistory),
          h(
            'ul',
            { class: 'legend' },
            input.windows
              .filter((account) => account.history.length > 0)
              .sort((a, b) => compareSources(a.source, b.source))
              .map((account) =>
                h('li', {}, [
                  h('i', {
                    style: `background:${seriesColor(
                      account.source,
                      input.windows.map((item) => item.source),
                      true,
                    )}`,
                    'aria-hidden': 'true',
                  }),
                  h(
                    'span',
                    {},
                    `${sourceLabel(account.source, input.lang)}${account.accounts > 1 ? ` · ${label(t.account, { n: account.account, total: account.accounts })}` : ''}`,
                  ),
                ]),
              ),
          ),
        ]),
        h('div', { id: 'cycles' }, [historyChart(input.windows, input.lang, input.timeZone)]),
      ]),
      h('div', { class: 'card' }, [h('h2', {}, t.modelShare), h('div', { id: 'share' }, [selected.share])]),
    ]),
    h('section', { class: 'card' }, [
      h('h2', {}, t.calendar),
      h('div', { class: 'scroll-x', id: 'cal', tabindex: 0 }, [calendarChart(view.calendar, input.lang)]),
      h(
        'div',
        { class: 'cal-meta' },
        (
          [
            ['daysUsed', view.calendar.daysUsed],
            ['currentStreak', view.calendar.currentStreak],
            ['longestStreak', view.calendar.longestStreak],
          ] as const
        ).map(([key, value]) =>
          h('span', {}, [
            h('span', {}, `${t[key]} `),
            h('b', { class: 'num' }, String(value)),
            h('span', {}, ` ${t.daysUnit}`),
          ]),
        ),
      ),
    ]),
    ...(problems.length > 0
      ? [
          h('section', { class: 'card', id: 'problems' }, [
            h('h2', {}, t.problems),
            h(
              'ul',
              {},
              problems.map((problem) => h('li', {}, problem)),
            ),
          ]),
        ]
      : []),
    h('footer', {}, [h('p', {}, t.footerApi), h('p', {}, t.footerNetwork)]),
  ];
  return `<!doctype html><html lang="${input.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${META_CONTENT_SECURITY_POLICY}"><title>tabane</title><style>${DASHBOARD_STYLES}</style></head><body>${renderNode(header(input))}${renderNode(h('main', {}, sections))}<script type="application/json" id="tabane-data">${serializeData(data)}</script><script>${CLIENT_SCRIPT}</script></body></html>`;
}
