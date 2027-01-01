import type { WorkResults } from '../core/work-results.ts';
import { formatCollectionTime } from './format.ts';
import { ageLabel, label, messages } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { h, type ViewNode } from './nodes.ts';

const STALE_MS = 26 * 60 * 60 * 1000;
const STATUSES = { done: 'workDone', failed: 'workFailed', rejected: 'workRejected' } as const;
const BADGES = { done: 'ok', failed: 'crit', rejected: 'warn' } as const;

type Messages = ReturnType<typeof messages>;
type Project = WorkResults['projects'][number];

interface ProjectEnv {
  readonly env: string;
  readonly displayName: string | undefined;
  readonly counts: readonly number[];
  readonly generatedAt: string;
  readonly days: number;
}

interface ProjectResults {
  readonly envs: Map<string, ProjectEnv>;
  readonly recent: (Project['recent'][number] & { readonly env: string })[];
}

function countsOf(project: Project): readonly number[] {
  return [
    project.done,
    project.failed,
    project.rejected,
    project.waiting.merge,
    project.waiting.proposals,
    project.waiting.attention,
  ];
}

function sumCounts(a: readonly number[], b: readonly number[]): readonly number[] {
  return a.map((count, i) => count + (b[i] ?? 0));
}

/**
 * Adds counts across environments only. Stored snapshots with a repeated project ID are rejected
 * when read; for any other caller the first entry stands and later ones are left out, so one
 * environment is never counted twice.
 */
function byProject(snapshots: NonNullable<DashboardInput['workResults']>): ReadonlyMap<string, ProjectResults> {
  const projects = new Map<string, ProjectResults>();
  for (const { env, results } of snapshots) {
    const seen = new Set<string>();
    for (const project of results.projects) {
      if (seen.has(project.id)) continue;
      seen.add(project.id);
      const group: ProjectResults = projects.get(project.id) ?? { envs: new Map(), recent: [] };
      const counts = countsOf(project);
      const previous = group.envs.get(env);
      group.envs.set(env, {
        env,
        displayName: results.displayName,
        counts: previous === undefined ? counts : sumCounts(previous.counts, counts),
        generatedAt: results.generatedAt,
        days: results.days,
      });
      group.recent.push(...project.recent.map((task) => ({ ...task, env })));
      projects.set(project.id, group);
    }
  }
  return projects;
}

function dateTime(at: string, timeZone: string): ViewNode {
  return h('time', { datetime: at }, formatCollectionTime(at, timeZone));
}

function countHeaders(t: Messages): ViewNode[] {
  return [t.workDone, t.workFailed, t.workRejected, t.workMerge, t.workProposals, t.workAttention].map((name) =>
    h('th', { scope: 'col', class: 'n' }, name),
  );
}

function countCells(counts: readonly number[]): ViewNode[] {
  return counts.map((count) => h('td', { class: 'n num' }, String(count)));
}

function totalsTable(counts: readonly number[], t: Messages, days: number): ViewNode {
  return h('table', {}, [
    h('caption', {}, `${t.total} (${label(t.workDays, { n: days })})`),
    h('colgroup', { span: 3 }),
    h('colgroup', { span: 3 }),
    h('thead', {}, [
      h('tr', {}, [
        ...[t.workDone, t.workFailed, t.workRejected].map((name) =>
          h('th', { scope: 'col', rowspan: 2, class: 'n' }, name),
        ),
        h('th', { scope: 'colgroup', colspan: 3 }, t.workWaiting),
      ]),
      h('tr', {}, countHeaders(t).slice(3)),
    ]),
    h('tbody', {}, [h('tr', {}, countCells(counts))]),
  ]);
}

function isStale(generatedAt: string, now: number): boolean {
  return now - Date.parse(generatedAt) > STALE_MS;
}

function envTable(envs: readonly ProjectEnv[], input: DashboardInput, t: Messages): ViewNode {
  const now = Date.parse(input.generatedAt);
  return h('table', {}, [
    h('thead', {}, [
      h('tr', {}, [
        h('th', { scope: 'col' }, t.env),
        ...countHeaders(t),
        h('th', { scope: 'col' }, t.workGenerated),
        h('th', { scope: 'col' }, t.workSpan),
      ]),
    ]),
    h(
      'tbody',
      {},
      envs.map(({ env, displayName, counts, generatedAt, days }) =>
        h('tr', {}, [
          h('th', { scope: 'row' }, displayName ? `${displayName} (${env})` : env),
          ...countCells(counts),
          h('td', {}, [
            dateTime(generatedAt, input.timeZone),
            h('div', { class: 'note' }, [
              h('span', {}, ageLabel(generatedAt, input.generatedAt, input.lang)),
              ...(isStale(generatedAt, now) ? [h('span', { class: 'badge stale' }, t.stale)] : []),
            ]),
          ]),
          h('td', {}, label(t.workDays, { n: days })),
        ]),
      ),
    ),
  ]);
}

function workCard(
  id: string,
  group: ProjectResults,
  totals: ReadonlyMap<number, readonly number[]>,
  input: DashboardInput,
  t: Messages,
): ViewNode {
  const titleId = `work-project-${id}`;
  const recent = group.recent
    .toSorted((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
    .slice(0, 20)
    .map((task) =>
      h('li', {}, [
        h('span', { class: `badge ${BADGES[task.status]}` }, t[STATUSES[task.status]]),
        h('span', {}, task.title),
        h('div', { class: 'note' }, [
          h('span', {}, `${task.env}:${task.id} · `),
          dateTime(task.finishedAt, input.timeZone),
        ]),
      ]),
    );
  return h('article', { class: 'card work-project' }, [
    h('h3', { id: titleId }, id),
    h('div', { class: 'scroll-x', tabindex: 0, role: 'region', 'aria-labelledby': titleId }, [
      ...Array.from(totals, ([days, counts]) => totalsTable(counts, t, days)),
      envTable([...group.envs.values()], input, t),
    ]),
    ...(recent.length === 0 ? [] : [h('ul', { class: 'work-recent' }, recent)]),
  ]);
}

/** Groups work snapshots across environments by project for the dashboard. */
export function renderWorkResults(input: DashboardInput): ViewNode[] {
  if (input.workResults === undefined || input.workResults.length === 0) return [];
  const t = messages(input.lang);
  const cards: ViewNode[] = [];
  const empty: string[] = [];
  const now = Date.parse(input.generatedAt);
  for (const [id, group] of [...byProject(input.workResults)].sort(([a], [b]) => a.localeCompare(b))) {
    const totals = new Map<number, readonly number[]>();
    for (const { days, counts } of group.envs.values()) {
      totals.set(days, sumCounts(totals.get(days) ?? [0, 0, 0, 0, 0, 0], counts));
    }
    if (
      group.recent.length === 0 &&
      [...totals.values()].every((row) => row.every((count) => count === 0)) &&
      ![...group.envs.values()].some(({ generatedAt }) => isStale(generatedAt, now))
    ) {
      empty.push(id);
    } else cards.push(workCard(id, group, totals, input, t));
  }
  return [
    h('section', { id: 'work-results', 'aria-labelledby': 'work-results-title' }, [
      h('h2', { id: 'work-results-title' }, t.workResults),
      ...(cards.length === 0 ? [] : [h('div', { class: 'work-results-grid' }, cards)]),
      ...(empty.length === 0
        ? []
        : [h('p', { class: 'note' }, label(t.workEmptyProjects, { projects: empty.join(t.listSeparator) }))]),
    ]),
  ];
}
