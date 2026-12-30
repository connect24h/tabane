// `tabane collect`: read this machine's logs, merge them into its month files, write and publish.
// The steps follow docs/ARCHITECTURE.md; only aggregation and merging (in core) decide anything.

import { basename } from 'node:path';
import type { Config } from '../config/schema.ts';
import { labelLimitSnapshot } from '../core/ledger/account-aliases.ts';
import { aggregateSources } from '../core/ledger/aggregate.ts';
import { mergeLedger, recountStart, withCollectionHeartbeat } from '../core/ledger/merge.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { aggregateWorkspaces } from '../core/ledger/workspaces.ts';
import { addDays, dayIn, startOfDay } from '../core/time.ts';
import type { Id, LimitSnapshot, UsageEvent } from '../core/usage.ts';
import { decrypt, encrypt } from '../crypto/age.ts';
import { listMonthFiles, readMonthFile, writeMonths } from '../storage/month-files.ts';
import type { CollectionStore } from '../storage/store.ts';
import type { AppContext } from './context.ts';
import { captureHerdrWorkspaces } from './herdr-workspaces.ts';
import { collectionKeys } from './keys.ts';
import { readSources } from './read-sources.ts';
import { openConfiguredStore, PLAINTEXT_MIGRATION_WARNING } from './store.ts';
import { buildSources } from './sources.ts';

/** Controls recounting, local writes, publication and recipient migration. */
export interface CollectOptions {
  /** Read every log the CLIs still keep, even when this machine already has history */
  readonly backfill?: boolean;
  /** false: compute only (`tabane preview`); nothing is written or published */
  readonly write?: boolean;
  /** false: write the files but skip git push / rclone copy */
  readonly publish?: boolean;
  /** Rewrite every month, including unchanged history, after changing encryption recipients. */
  readonly reencrypt?: boolean;
}

/** A source that could not be read or counted; its recorded history remains intact. */
export interface SourceFailure {
  readonly id: Id;
  readonly error: string;
}

/** Recounted usage, required rewrites and publication diagnostics. */
export interface CollectResult {
  /** Months to write for usage changes, a heartbeat or storage/recipient changes */
  readonly changed: readonly string[];
  /** The resulting months (for preview) */
  readonly months: Readonly<Record<string, LedgerMonth>>;
  /** Files written this run */
  readonly written: readonly string[];
  readonly published: boolean;
  readonly failures: readonly SourceFailure[];
  readonly droppedEvents: Readonly<Record<Id, number>>;
  /** Databases per source that could not be read completely; their usage may be missing */
  readonly unreadableDatabases: Readonly<Record<Id, number>>;
  /** Declarative files per source that could not be read completely */
  readonly unreadableFiles: Readonly<Record<Id, number>>;
  readonly problems: readonly string[];
}

async function readOwnMonths(config: Config, identities: readonly string[], encryptedOnly: boolean) {
  const months: Record<string, LedgerMonth> = {};
  const plainMonths: string[] = [];
  const skippedMonths = new Set<string>();
  const problems: string[] = [];
  const files = await listMonthFiles(
    config.storage.path,
    config.env,
    encryptedOnly
      ? (problem, month) => {
          if (month !== undefined) skippedMonths.add(month);
          problems.push(problem);
        }
      : undefined,
  );
  for (const file of files) {
    // An unreadable month throws: overwriting it would destroy history that cannot be recounted.
    const month = await readMonthFile(file, identities, { decrypt });
    months[month.month] = month;
    if (!file.encrypted) plainMonths.push(month.month);
  }
  return { months, plainMonths, skippedMonths, problems };
}

interface CollectionRun extends CollectOptions {
  readonly write: boolean;
  readonly publish: boolean;
  readonly now: Date;
  readonly store: CollectionStore;
}

function hasAgyUsage(month: LedgerMonth): boolean {
  return Object.values(month.days).some((sources) => sources.agy !== undefined);
}

function agyStepHistory(existing: Readonly<Record<string, LedgerMonth>>) {
  const months = Object.values(existing);
  const recorded = months
    .flatMap((month) => month.agyStepDaysFrom ?? [])
    .sort()
    .at(-1);
  if (recorded !== undefined) return { start: recorded };
  const lastAgyDay = months
    .flatMap((month) => Object.keys(month.days).filter((day) => month.days[day]?.agy !== undefined))
    .sort()
    .at(-1);
  if (lastAgyDay === undefined) return { start: '1970-01-01' };
  // Preserve whole days already counted by the legacy reader.
  return { start: addDays(lastAgyDay, 1), migrate: lastAgyDay.slice(0, 7) };
}

async function collectWithStore(config: Config, ctx: AppContext, run: CollectionRun): Promise<CollectResult> {
  const { now, write, publish, store } = run;

  if (publish) await store.sync(config.env);

  let identities: readonly string[] = [];
  let recipients: readonly string[] | null = null;
  if (config.encryption.enabled) {
    ({ identities, recipients } = await collectionKeys(config.encryption, ctx.environment.platform));
  }

  const encryptedOnly = config.encryption.enabled && !config.encryption.allowPlaintextMigration;
  const {
    months: existing,
    plainMonths,
    skippedMonths,
    problems: storageProblems,
  } = await readOwnMonths(config, identities, encryptedOnly);
  // Rebucketing retained logs can add a second copy on an adjacent day or month.
  const recordedZone = Object.keys(existing)
    .sort()
    .reverse()
    .map((key) => existing[key]?.timeZone)
    .find((zone) => zone !== undefined);
  const timeZone = recordedZone ?? config.timeZone;
  const agyHistory = agyStepHistory(existing);
  const agySince = startOfDay(agyHistory.start, timeZone);
  // Heartbeats and limits can arrive before the first usage logs.
  const hasUsage = Object.values(existing).some((month) => Object.keys(month.days).length > 0);
  const since = !hasUsage || run.backfill === true ? new Date(0) : startOfDay(recountStart(now, timeZone), timeZone);

  const [built, workspaceLabels] = await Promise.all([
    buildSources(config, ctx, { writeState: write, timeZone }),
    write ? captureHerdrWorkspaces(config.sources.herdr, ctx, now) : undefined,
  ]);
  const outcomes = await readSources(built.sources, { since, now });

  const events = new Map<Id, readonly UsageEvent[]>();
  const limits = new Map<Id, LimitSnapshot>();
  const aliases = config.accountAliases[config.env];
  const failures: SourceFailure[] = [];
  const droppedEvents: Record<Id, number> = {};
  const unreadableDatabases: Record<Id, number> = {};
  const unreadableFiles: Record<Id, number> = {};
  const problems = [...built.problems, ...storageProblems];
  if (config.encryption.enabled && config.encryption.allowPlaintextMigration && plainMonths.length > 0) {
    problems.push(PLAINTEXT_MIGRATION_WARNING);
  }
  if (timeZone !== config.timeZone) {
    problems.push(
      `Keeping ledger timeZone ${timeZone} for ${config.env} (configured: ${config.timeZone}) to avoid counting logs twice`,
    );
  }
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push({ id: outcome.id, error: outcome.error });
      continue;
    }
    events.set(
      outcome.id,
      outcome.id === 'agy' ? outcome.reading.events.filter((event) => event.at >= agySince) : outcome.reading.events,
    );
    if (outcome.reading.droppedEvents !== undefined) droppedEvents[outcome.id] = outcome.reading.droppedEvents;
    if (outcome.reading.unreadableDatabases !== undefined) {
      unreadableDatabases[outcome.id] = outcome.reading.unreadableDatabases;
    }
    if (outcome.reading.unreadableFiles !== undefined) unreadableFiles[outcome.id] = outcome.reading.unreadableFiles;
    if (outcome.reading.limits === undefined) continue;
    limits.set(outcome.id, labelLimitSnapshot(outcome.reading.limits, aliases?.[outcome.id]));
  }

  // Totals the ledger cannot hold fail that source alone, like a failed read: the other sources are
  // still written, and nothing from the rejected one (usage, workspaces, quotas) is merged.
  const { days: counted, rejected } = aggregateSources(events, timeZone);
  for (const [id, error] of rejected) {
    failures.push({ id, error });
    events.delete(id);
    limits.delete(id);
  }
  for (const [id, snapshot] of limits) {
    if (snapshot.windows.some((window) => window.account === undefined && window.usedPercent !== null)) {
      problems.push(`${id}: quota account label is missing; set accountAliases or name the source profiles`);
    }
  }

  const merged = mergeLedger({
    existing,
    env: config.env,
    counted,
    ...(recipients !== null && workspaceLabels !== undefined
      ? { workspaces: aggregateWorkspaces(events, workspaceLabels, timeZone) }
      : {}),
    limits,
    now,
    timeZone,
  });

  const rewrites = [
    ...new Set([
      ...merged.changed,
      ...(recipients === null ? [] : plainMonths),
      ...(run.reencrypt === true ? Object.keys(merged.months) : []),
      ...(events.has('agy') && agyHistory.migrate !== undefined ? [agyHistory.migrate] : []),
    ]),
  ].sort();
  const allowIdleHeartbeat = write && (events.size > 0 || (outcomes.length === 0 && built.problems.length === 0));
  const plan = withCollectionHeartbeat(
    { months: merged.months, changed: rewrites },
    {
      env: config.env,
      now,
      timeZone,
      collectorVersion: write ? ctx.collectorVersion : undefined,
      heartbeatHours: config.collect.heartbeatHours,
    },
    allowIdleHeartbeat,
  );
  const { months } = plan;
  // Creating an encrypted sibling would hide unmigrated history from the opt-in reader.
  const changed = plan.changed.filter((month) => !skippedMonths.has(month));
  const markedMonths = { ...months };
  if (events.has('agy')) {
    for (const key of changed) {
      const month = months[key];
      if (month !== undefined && hasAgyUsage(month))
        markedMonths[key] = { ...month, agyStepDaysFrom: agyHistory.start };
    }
  }
  const result = {
    changed,
    months: markedMonths,
    failures,
    problems,
    droppedEvents,
    unreadableDatabases,
    unreadableFiles,
  };
  if (!write) return { ...result, written: [], published: false };

  const written =
    changed.length === 0
      ? []
      : await writeMonths(
          config.storage.path,
          config.env,
          recipients === null
            ? { months: markedMonths, changed, recipients: null }
            : { months: markedMonths, changed, recipients, encrypt, preservePlaintext: encryptedOnly },
        );

  const published = publish
    ? await store.publish(
        config.env,
        `usage: ${config.env} ${dayIn(now, timeZone)}`,
        written.map((p) => basename(p)),
        (problem) => problems.push(problem),
      )
    : false;
  return { ...result, written, published };
}

/** Recounts local sources, preserves unreadable history and optionally writes and publishes months. */
export async function collect(config: Config, ctx: AppContext, options: CollectOptions = {}): Promise<CollectResult> {
  const write = options.write ?? true;
  const publish = write && (options.publish ?? true);
  const now = ctx.now();
  const store = openConfiguredStore(config, ctx);
  const run = (lockedStore: CollectionStore) =>
    collectWithStore(config, ctx, { ...options, write, publish, now, store: lockedStore });

  return write ? store.withWriteLock(run) : run(store);
}
