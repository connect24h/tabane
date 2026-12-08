import { dayIn } from '../time.ts';
import { totalTokens, type Id, type UsageEvent } from '../usage.ts';
import { workspaceSourceSchema, type WorkspaceDay, type WorkspaceDays, type WorkspaceSource } from './schema.ts';

type SourceTotals = Partial<Record<WorkspaceSource, number>>;

/** Sums matched Claude and Codex events by local day, workspace label and source. */
export function aggregateWorkspaces(
  eventsBySource: ReadonlyMap<Id, readonly UsageEvent[]>,
  labels: ReadonlyMap<string, string>,
  timeZone: string,
): WorkspaceDays {
  const days = new Map<string, Map<string, SourceTotals>>();
  if (labels.size === 0) return {};
  for (const source of workspaceSourceSchema.options) {
    for (const event of eventsBySource.get(source) ?? []) {
      const label = event.sessionId === undefined ? undefined : labels.get(`${source}:${event.sessionId}`);
      if (label === undefined) continue;
      const day = dayIn(event.at, timeZone);
      const workspaces = days.get(day) ?? new Map<string, SourceTotals>();
      const totals = workspaces.get(label) ?? {};
      totals[source] = (totals[source] ?? 0) + totalTokens(event.tokens);
      workspaces.set(label, totals);
      days.set(day, workspaces);
    }
  }
  return Object.fromEntries([...days].map(([day, workspaces]) => [day, Object.fromEntries(workspaces)]));
}

/** Replaces recounted sources as a unit so moving a session cannot double-count its tokens. */
export function mergeWorkspaceDay(current: WorkspaceDay, incoming: WorkspaceDay, inWindow: boolean): WorkspaceDay {
  const sources = workspaceSourceSchema.options.filter(
    (source) => inWindow || !Object.values(current).some((usage) => usage[source] !== undefined),
  );
  const replaced = sources.filter((source) => Object.values(incoming).some((usage) => usage[source] !== undefined));
  return Object.fromEntries(
    [...new Set([...Object.keys(current), ...Object.keys(incoming)])].flatMap((label) => {
      const totals = Object.fromEntries(
        workspaceSourceSchema.options.flatMap((source) => {
          const value = (replaced.includes(source) ? incoming : current)[label]?.[source];
          return value === undefined ? [] : [[source, value]];
        }),
      );
      return Object.keys(totals).length === 0 ? [] : [[label, totals]];
    }),
  );
}
