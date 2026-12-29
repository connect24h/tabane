import { errorMessage, TabaneError } from '../errors.ts';
import { describeIssues } from '../issues.ts';
import { dayIn } from '../time.ts';
import { storableModelName } from '../rules.ts';
import type { Id, UsageEvent } from '../usage.ts';
import { ledgerDaysSchema, type LedgerDays, type ModelDay, type ModelDays, type SourceDays } from './schema.ts';

interface Accumulator {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  events: number;
  costUsd: number | null;
}

/** Sums usage events per calendar day (in the zone), source and model. */
export function aggregateDays(eventsBySource: ReadonlyMap<Id, readonly UsageEvent[]>, timeZone: string): LedgerDays {
  const totals = new Map<string, Map<Id, Map<string, Accumulator>>>();

  for (const [source, events] of eventsBySource) {
    for (const event of events) {
      const day = dayIn(event.at, timeZone);
      const bySource = totals.get(day) ?? new Map<Id, Map<string, Accumulator>>();
      totals.set(day, bySource);
      const byModel = bySource.get(source) ?? new Map<string, Accumulator>();
      bySource.set(source, byModel);
      // Logs and plugins may carry a local file path or an address as the model name; neither may
      // reach the ledger.
      const model = storableModelName(event.model);
      const acc = byModel.get(model) ?? {
        input: 0,
        cachedInput: 0,
        cacheWrite: 0,
        output: 0,
        events: 0,
        costUsd: null,
      };
      byModel.set(model, acc);

      acc.input += event.tokens.input;
      acc.cachedInput += event.tokens.cachedInput;
      acc.cacheWrite += event.tokens.cacheWrite;
      acc.output += event.tokens.output;
      acc.events += event.count ?? 1;
      if (event.costUsd !== null) acc.costUsd = (acc.costUsd ?? 0) + event.costUsd;
    }
  }

  const days: Record<string, SourceDays> = {};
  for (const [day, bySource] of totals) {
    const sources: Record<Id, ModelDays> = {};
    for (const [source, byModel] of bySource) {
      sources[source] = Object.fromEntries([...byModel].map(([model, acc]): [string, ModelDay] => [model, { ...acc }]));
    }
    days[day] = sources;
  }
  const parsed = ledgerDaysSchema.safeParse(days);
  if (!parsed.success) {
    throw new TabaneError('SOURCE_INVALID', `Invalid daily totals: ${describeIssues(parsed.error.issues).join(', ')}`);
  }
  return parsed.data;
}

/** Daily totals of the sources that fit the ledger, and why each other source was left out. */
export interface SourceAggregation {
  readonly days: LedgerDays;
  /** Source id → reason; none of that source's days are counted, so its recorded history stays. */
  readonly rejected: ReadonlyMap<Id, string>;
}

/**
 * Sums each source separately, so one whose totals the ledger cannot hold (too many models in a
 * day, a token overflow) is left out whole while the others are still counted.
 */
export function aggregateSources(
  eventsBySource: ReadonlyMap<Id, readonly UsageEvent[]>,
  timeZone: string,
): SourceAggregation {
  const sourcesByDay = new Map<string, [Id, ModelDays][]>();
  const rejected = new Map<Id, string>();
  for (const [source, events] of eventsBySource) {
    let counted: LedgerDays;
    try {
      counted = aggregateDays(new Map([[source, events]]), timeZone);
    } catch (error) {
      if (!(error instanceof TabaneError) || error.code !== 'SOURCE_INVALID') throw error;
      rejected.set(source, errorMessage(error));
      continue;
    }
    for (const [day, sources] of Object.entries(counted)) {
      const models = sources[source];
      if (models === undefined) continue;
      const entries = sourcesByDay.get(day) ?? [];
      entries.push([source, models]);
      sourcesByDay.set(day, entries);
    }
  }
  const days = Object.fromEntries([...sourcesByDay].map(([day, sources]) => [day, Object.fromEntries(sources)]));
  return { days, rejected };
}
