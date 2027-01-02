import type { AccountWindow } from '../core/goals/accounts.ts';
import type { BudgetStatus } from '../core/goals/budgets.ts';
import { compareAccounts, compareSources, seriesColor } from './colors.ts';
import { formatNumber, formatUsd } from './format.ts';
import { accountLabel, ageLabel, dateLabel, label, messages, resetLabel, sourceLabel, windowLabel } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { h } from './nodes.ts';
import type { ViewNode } from './nodes.ts';

interface AccountCard {
  readonly primary: AccountWindow;
  readonly short: readonly AccountWindow[];
}

function matchingWeek(short: AccountWindow, weekly: readonly AccountWindow[]): AccountWindow | undefined {
  const candidates = weekly.filter(
    (week) => week.source === short.source && week.window === short.window.replace(/5h$/, '7d'),
  );
  if (short.accountLabel !== undefined) return candidates.find((week) => week.accountLabel === short.accountLabel);
  if (candidates.length === 1 && candidates[0]?.accountLabel === undefined) return candidates[0];
  const owners = short.envs.map((env) => candidates.filter((week) => week.envs.includes(env)));
  const owner = owners[0]?.[0];
  return owner !== undefined &&
    owner.accountLabel === undefined &&
    owners.every((matches) => matches.length === 1 && matches[0] === owner)
    ? owner
    : undefined;
}

function pairWindows(windows: readonly AccountWindow[]): AccountCard[] {
  const weekly = windows.filter(({ window }) => window === '7d' || window === '3p-7d');
  const byWeek = new Map<AccountWindow, AccountWindow[]>();
  const paired = new Set<AccountWindow>();
  for (const short of windows.filter(({ window }) => window === '5h' || window === '3p-5h')) {
    const week = matchingWeek(short, weekly);
    if (week === undefined) continue;
    byWeek.set(week, [...(byWeek.get(week) ?? []), short]);
    paired.add(short);
  }
  // A named account reports its third-party quota as separate windows; they belong on the same card.
  for (const extra of weekly.filter(({ window, accountLabel }) => window === '3p-7d' && accountLabel !== undefined)) {
    const standard = weekly.find(
      (week) => week.window === '7d' && week.source === extra.source && week.accountLabel === extra.accountLabel,
    );
    if (standard === undefined) continue;
    byWeek.set(standard, [...(byWeek.get(standard) ?? []), extra, ...(byWeek.get(extra) ?? [])]);
    paired.add(extra);
  }
  return windows
    .toSorted(compareAccounts)
    .filter((window) => !paired.has(window))
    .map((primary) => ({
      primary,
      short: (byWeek.get(primary) ?? []).toSorted(compareAccounts),
    }));
}

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

function severity(percent: number | null, input: DashboardInput): 'ok' | 'warn' | 'crit' {
  if (percent !== null && percent >= input.warnPercent) return 'crit';
  if (percent !== null && input.cautionPercent !== null && percent >= input.cautionPercent) return 'warn';
  return 'ok';
}

function status(window: AccountWindow, input: DashboardInput): 'reset' | 'stale' | 'unknown' | 'ok' | 'warn' | 'crit' {
  if (window.level === 'reset') return 'reset';
  if (window.stale || window.level === 'stale') return 'stale';
  if (window.usedPercent === null) return 'unknown';
  return severity(window.usedPercent, input);
}

function statusPill(state: ReturnType<typeof status>, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  return h(
    'span',
    { class: `badge status ${state}` },
    t[state === 'crit' ? 'critical' : state === 'warn' ? 'warning' : state],
  );
}

function track(
  window: { readonly usedPercent: number | null; readonly elapsed: number | null },
  input: DashboardInput,
  compact = false,
): ViewNode {
  const { usedPercent, elapsed } = window;
  return h(
    'div',
    {
      class: compact ? 'track compact' : 'track',
      ...(!compact && elapsed !== null ? { title: messages(input.lang).elapsed } : {}),
      'aria-hidden': 'true',
    },
    [
      ...(usedPercent === null
        ? []
        : [h('div', { class: `fill ${severity(usedPercent, input)}`, style: `width:${clamp(usedPercent)}%` })]),
      ...(compact || elapsed === null ? [] : [h('div', { class: 'pace', style: `left:${clamp(elapsed * 100)}%` })]),
    ],
  );
}

function usageLabels(percent: number | null, input: DashboardInput): ViewNode[] {
  const t = messages(input.lang);
  if (percent === null) return [h('strong', { class: 'remaining' }, t.unknown)];
  return [
    h('strong', { class: 'remaining num' }, label(t.remaining, { n: formatNumber(clamp(100 - percent)) })),
    h('span', { class: 'used num' }, label(t.used, { n: formatNumber(percent) })),
  ];
}

function resetTime(window: AccountWindow, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  if (window.level === 'reset') return h('span', {}, t.reset);
  if (window.resetsAt === null) return h('span', {}, window.usedPercent === null ? t.notReported : t.unknown);
  return h(
    'time',
    { datetime: window.resetsAt, title: dateLabel(window.resetsAt, input.timeZone, input.lang) },
    label(t.resetIn, { time: resetLabel(window.resetsAt, input.generatedAt, input.lang) }),
  );
}

function limitTitle(provider: string, name: string, color: string): ViewNode {
  // Long names are clamped to two lines; the title and keyboard focus reveal the full name.
  return h('h3', { title: name, tabindex: 0 }, [
    h('span', { class: 'limit-provider' }, [
      h('i', { class: 'cli-chip', style: `background:${color}`, 'aria-hidden': 'true' }),
      h('span', {}, provider),
    ]),
    h('span', { class: 'limit-account' }, name),
  ]);
}

function accountHeader(card: AccountCard, input: DashboardInput, color: string): ViewNode {
  const { primary, short } = card;
  const name = accountLabel(primary, input.lang);
  const primaryStatus = status(primary, input);
  const states = [primaryStatus, ...short.map((window) => status(window, input))];
  const state = states.includes('crit') ? 'crit' : states.includes('warn') ? 'warn' : primaryStatus;
  return h('div', { class: 'limit-head' }, [
    limitTitle(sourceLabel(primary.source, input.lang), name, color),
    statusPill(state, input),
  ]);
}

function shortGauge(window: AccountWindow, name: string, input: DashboardInput): ViewNode {
  return h('div', { class: 'short-gauge' }, [
    h('div', { class: 'limit-meta' }, [
      h('div', { class: 'short-usage', title: name }, [
        h('b', {}, windowLabel(window.window, input.lang)),
        h('span', { class: 'short-account' }, name),
        ...usageLabels(window.usedPercent, input),
      ]),
      resetTime(window, input),
    ]),
    track(window, input, true),
  ]);
}

function locationFooter({ primary, short }: AccountCard, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const names = [...input.months.map((month) => month.env), ...input.windows.flatMap((window) => window.envs)];
  const locations = [...new Set([...primary.envs, ...short.flatMap((window) => window.envs)])];
  return h('div', { class: 'lim-src' }, [
    h(
      'span',
      {},
      label(t.observed, {
        env: primary.observingEnv,
        ago: ageLabel(primary.observedAt, input.generatedAt, input.lang),
      }),
    ),
    h(
      'div',
      { class: 'envs', role: 'group', 'aria-label': t.sharedLocations },
      locations.map((env) =>
        h('span', {}, [
          h('i', { class: 'env-dot', style: `background:${seriesColor(env, names)}`, 'aria-hidden': 'true' }),
          h('span', {}, env),
        ]),
      ),
    ),
  ]);
}

function accountTile(card: AccountCard, input: DashboardInput, color: string): ViewNode {
  const { primary, short } = card;
  const t = messages(input.lang);
  const projected = primary.projectedPercent;
  const unused = primary.unusedPercent;
  return h('article', { class: 'card lim-card', 'data-source': primary.source }, [
    accountHeader(card, input, color),
    h('div', { class: 'limit-window' }, windowLabel(primary.window, input.lang)),
    h('div', { class: 'limit-usage' }, usageLabels(primary.usedPercent, input)),
    track(primary, input),
    h('div', { class: 'limit-meta' }, [
      resetTime(primary, input),
      ...(projected === null
        ? []
        : [
            h(
              'span',
              projected > 100 ? { class: 'warn-text', title: t.ahead } : {},
              label(t.projected, { n: Math.round(projected) }),
            ),
          ]),
    ]),
    ...(unused !== null && unused > 0 ? [h('div', { class: 'note' }, label(t.unused, { n: Math.round(unused) }))] : []),
    ...short.map((window) => shortGauge(window, accountLabel(primary, input.lang), input)),
    locationFooter(card, input),
  ]);
}

function budgetTile(budget: BudgetStatus, input: DashboardInput, color: string): ViewNode {
  const t = messages(input.lang);
  const projected = budget.projectedPercent;
  const remaining = Math.max(0, budget.budgetUsd - budget.spentUsd);
  return h('article', { class: 'card lim-card', 'data-source': budget.source }, [
    h('div', { class: 'limit-head' }, [
      limitTitle(sourceLabel(budget.source, input.lang), t.allAccounts, color),
      statusPill(severity(budget.usedPercent, input), input),
    ]),
    h('div', { class: 'limit-window' }, t.budgets),
    h('div', { class: 'limit-usage' }, [
      h('strong', { class: 'remaining num' }, label(t.budgetRemaining, { amount: formatUsd(remaining) })),
      h('span', { class: 'used num' }, label(t.used, { n: formatNumber(budget.usedPercent) })),
    ]),
    track(budget, input),
    h('div', { class: 'limit-meta' }, [
      h('span', { class: 'num' }, `${formatUsd(budget.spentUsd)} / ${formatUsd(budget.budgetUsd)}`),
      ...(projected === null
        ? []
        : [
            h(
              'span',
              projected > 100 ? { class: 'warn-text', title: t.overBudget } : {},
              label(t.projected, { n: Math.round(projected) }),
            ),
          ]),
    ]),
  ]);
}

function providerFilter(counts: ReadonlyMap<string, number>, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return h('div', { class: 'provider-filter', role: 'group', 'aria-label': t.providers }, [
    h(
      'button',
      { type: 'button', 'data-source-filter': 'all', 'data-filter-all': '', 'aria-pressed': 'true' },
      `${t.allProviders} (${total})`,
    ),
    ...[...counts.keys()]
      .sort(compareSources)
      .map((source) =>
        h(
          'button',
          { type: 'button', 'data-source-filter': source, 'aria-pressed': 'false' },
          `${sourceLabel(source, input.lang)} (${counts.get(source) ?? 0})`,
        ),
      ),
  ]);
}

/** Generates the quota panel body, provider controls and count of accounts with an active limit alert. */
export function renderLimits(input: DashboardInput): {
  readonly content: readonly ViewNode[];
  readonly alerts: number;
} {
  const accounts = pairWindows(input.windows);
  const counts = new Map<string, number>();
  for (const { source } of [...accounts.map(({ primary }) => primary), ...input.budgets]) {
    counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  const sources = [...counts.keys()].sort(compareSources);
  const color = (source: string) => seriesColor(source, sources, true);
  const cards = sources.flatMap((source) => [
    ...accounts
      .filter(({ primary }) => primary.source === source)
      .map((card) => accountTile(card, input, color(source))),
    ...input.budgets
      .filter((budget) => budget.source === source)
      .map((budget) => budgetTile(budget, input, color(source))),
  ]);
  const names = new Set(accounts.map(({ primary }) => primary.accountLabel));
  names.delete(undefined);
  const multiAccount = accounts.length > 1 && (names.size > 1 || accounts.some(({ primary }) => primary.accounts > 1));
  const t = messages(input.lang);
  return {
    content: [
      ...(sources.length > 1 || multiAccount ? [providerFilter(counts, input)] : []),
      h('div', { class: 'grid', id: 'limits' }, cards.length > 0 ? cards : [h('p', { class: 'note empty' }, t.noData)]),
    ],
    alerts: accounts.filter(({ primary, short }) =>
      [primary, ...short].some((window) => {
        const state = status(window, input);
        return state === 'warn' || state === 'crit';
      }),
    ).length,
  };
}
