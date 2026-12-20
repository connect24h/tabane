import type { EnvironmentWorkResults, WorkResults } from '../core/work-results.ts';
import { formatCollectionTime } from './format.ts';
import { ageLabel, label, messages } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { h, type ViewNode } from './nodes.ts';

const STALE_MS = 26 * 60 * 60 * 1000;
const STATUSES = { done: 'workDone', failed: 'workFailed', rejected: 'workRejected' } as const;
const BADGES = { done: 'ok', failed: 'crit', rejected: 'warn' } as const;

function dateTime(at: string, timeZone: string): ViewNode {
  return h('time', { datetime: at }, formatCollectionTime(at, timeZone));
}

function projectTable(project: WorkResults['projects'][number], t: ReturnType<typeof messages>): ViewNode {
  const primary = [t.workDone, t.workFailed, t.workRejected];
  const waiting = [t.workMerge, t.workProposals, t.workAttention];
  const counts = [
    project.done,
    project.failed,
    project.rejected,
    project.waiting.merge,
    project.waiting.proposals,
    project.waiting.attention,
  ];
  return h('table', {}, [
    h('colgroup', { span: 3 }),
    h('colgroup', { span: 3 }),
    h('thead', {}, [
      h('tr', {}, [
        ...primary.map((name) => h('th', { scope: 'col', rowspan: 2 }, name)),
        h('th', { scope: 'colgroup', colspan: 3 }, t.workWaiting),
      ]),
      h(
        'tr',
        {},
        waiting.map((name) => h('th', { scope: 'col' }, name)),
      ),
    ]),
    h('tbody', {}, [
      h(
        'tr',
        {},
        counts.map((count) => h('td', { class: 'n num' }, String(count))),
      ),
    ]),
  ]);
}

function projectResults(project: WorkResults['projects'][number], input: DashboardInput, titleId: string): ViewNode {
  const t = messages(input.lang);
  const recent = project.recent.map((task) =>
    h('li', {}, [
      h('span', { class: `badge ${BADGES[task.status]}` }, t[STATUSES[task.status]]),
      h('span', {}, task.title),
      dateTime(task.finishedAt, input.timeZone),
    ]),
  );
  return h('div', { class: 'work-project' }, [
    h('h4', { id: titleId }, project.id),
    h('div', { class: 'scroll-x', tabindex: 0, role: 'region', 'aria-labelledby': titleId }, [
      projectTable(project, t),
    ]),
    ...(recent.length === 0 ? [] : [h('ul', { class: 'work-recent' }, recent)]),
  ]);
}

function workCard({ env, results }: EnvironmentWorkResults, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const stale = Date.parse(input.generatedAt) - Date.parse(results.generatedAt) > STALE_MS;
  return h('article', { class: 'card' }, [
    h('h3', {}, env),
    h('p', { class: 'work-meta note' }, [
      h('span', {}, [h('span', {}, `${t.workGenerated} `), dateTime(results.generatedAt, input.timeZone)]),
      h('span', {}, ageLabel(results.generatedAt, input.generatedAt, input.lang)),
      h('span', {}, label(t.workDays, { n: results.days })),
      ...(stale ? [h('span', { class: 'badge stale' }, t.stale)] : []),
    ]),
    ...results.projects.map((project, index) => projectResults(project, input, `work-${env}-project-${index}`)),
  ]);
}

/** Renders the latest available snapshot for each environment as a standalone dashboard section. */
export function renderWorkResults(input: DashboardInput): ViewNode[] {
  if (input.workResults === undefined || input.workResults.length === 0) return [];
  return [
    h('section', { id: 'work-results', 'aria-labelledby': 'work-results-title' }, [
      h('h2', { id: 'work-results-title' }, messages(input.lang).workResults),
      h(
        'div',
        { class: 'work-results-grid' },
        input.workResults.map((snapshot) => workCard(snapshot, input)),
      ),
    ]),
  ];
}
