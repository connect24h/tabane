import type { DashboardInput } from './input.ts';
import { h, type ViewNode } from './nodes.ts';

/** This summary belongs only to the environment that produced the report. */
export function renderSessionTrace({ sessionTrace, lang, timeZone }: DashboardInput): ViewNode[] {
  if (!sessionTrace) return [];
  const ja = lang === 'ja';
  const headers = ja
    ? ['エージェント', 'セッション数', 'ツールエラー数', 'トークン数']
    : ['Agent', 'Sessions', 'Tool errors', 'Tokens'];
  const rows = Object.entries(sessionTrace.groups).map(([name, group]) =>
    h('tr', {}, [
      h('th', { scope: 'row' }, name === 'claude' ? 'Claude Code' : 'Codex'),
      ...[group.runs, group.toolErrors, group.tokens].map((value) =>
        h('td', { class: 'n' }, value.toLocaleString(lang)),
      ),
    ]),
  );
  const date = new Date(sessionTrace.until).toLocaleString(lang, { timeZone, timeZoneName: 'short' });
  return [
    h('section', { id: 'session-trace', 'aria-labelledby': 'session-trace-title' }, [
      h(
        'h2',
        { id: 'session-trace-title' },
        ja
          ? 'Stratum · この環境の作業ログ（直近7日間に更新したタスク）'
          : 'Stratum · Local sessions for tasks updated in the last 7 days',
      ),
      h('article', { class: 'card work-project' }, [
        h('div', { class: 'scroll-x', tabindex: 0, role: 'region', 'aria-labelledby': 'session-trace-title' }, [
          h('table', {}, [
            h('thead', {}, [
              h(
                'tr',
                {},
                headers.map((title, i) => h('th', { scope: 'col', class: i ? 'n' : '' }, title)),
              ),
            ]),
            h('tbody', {}, rows),
          ]),
        ]),
        h(
          'p',
          { class: 'note' },
          date + (ja ? ' 集計。トークン数には推定値を含む場合があります。' : ' · Token counts may include estimates.'),
        ),
        ...(sessionTrace.partial
          ? [h('span', { class: 'badge warn' }, ja ? '一部のログのみ集計しました' : 'Partial results')]
          : []),
      ]),
    ]),
  ];
}
