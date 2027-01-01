import { z } from 'zod';
import { TabaneError } from './errors.ts';
import { displayNameSchema } from './usage.ts';
import { formatPath } from './issues.ts';

/** Bounds a work snapshot even when every title character is JSON-escaped. */
export const MAX_WORK_RESULTS_BYTES = 4 * 1024 * 1024;

const count = z.int().nonnegative();
const timestamp = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
const recentTask = z
  .strictObject({
    id: count,
    title: z.string().max(200),
    status: z.enum(['done', 'failed', 'rejected']),
    finishedAt: timestamp,
  })
  .readonly();
const project = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    done: count,
    failed: count,
    rejected: count,
    waiting: z.strictObject({ merge: count, proposals: count, attention: count }).readonly(),
    recent: z.array(recentTask).max(20).readonly(),
  })
  .readonly();
const taskPreview = z.strictObject({ title: z.string().max(201), summary: z.string().max(361) });
const traceSchema = z
  .strictObject({
    tasks: z.record(z.string().regex(/^(0|[1-9][0-9]*)$/), taskPreview).optional(),
    until: count.max(8640000000000000),
    partial: z.boolean(),
    rows: z
      .array(
        z.strictObject({
          taskId: count,
          harness: z.enum(['claude', 'codex']),
          review: count.nullable(),
          startedAt: count.max(8640000000000000),
          durationMs: count,
          events: count,
          tokens: count,
          toolCalls: count,
          toolErrors: count,
          anomalies: z.strictObject({
            repeated_shell_failure: count.optional(),
            edit_test_loop: count.optional(),
            error_burst: count.optional(),
            unverified_edit: count.optional(),
          }),
        }),
      )
      .max(16000),
  })
  .refine(({ rows, tasks }) => {
    if (!tasks) return true;
    const ids = new Set(rows.map((row) => String(row.taskId)));
    return Object.keys(tasks).every((id) => ids.has(id));
  }, 'Unlinked task preview');

const workResultsSchema = z
  .strictObject({
    schema: z.literal('tabane-work-results/v1'),
    generatedAt: timestamp,
    days: count,
    displayName: displayNameSchema.optional(),
    trace: traceSchema.optional(),
    projects: z.array(project).max(100).readonly(),
  })
  .readonly();

/** Validated tabane-work summary for a single environment. */
export type WorkResults = z.infer<typeof workResultsSchema>;

/** Identifies a validated summary by its environment filename in storage. */
export interface EnvironmentWorkResults {
  readonly env: string;
  readonly results: WorkResults;
}

/** Raised for a snapshot that lists one project more than once, so readers can report it specifically. */
export class DuplicateWorkProjectError extends TabaneError {
  constructor(index: number) {
    super('CONFIG_INVALID', `Invalid work results: duplicate project ID at ${formatPath(['projects', index])}`);
  }
}

/** Returns the position of the first project whose ID already appeared earlier in the snapshot. */
function duplicateProjectIndex(projects: WorkResults['projects']): number {
  const seen = new Set<string>();
  return projects.findIndex(({ id }) => seen.size === seen.add(id).size);
}

/**
 * Parses one strict v1 document without exposing its contents in errors. A project ID may appear
 * once per snapshot: counts for a repeated ID would otherwise be added twice for one environment.
 */
export function parseWorkResults(text: string): WorkResults {
  if (Buffer.byteLength(text, 'utf8') > MAX_WORK_RESULTS_BYTES) {
    throw new TabaneError('CONFIG_INVALID', 'Invalid work results: document exceeds 4 MiB');
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new TabaneError('CONFIG_INVALID', 'Invalid work results: expected JSON');
  }
  const parsed = workResultsSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const detail =
      issue?.path[0] === 'schema'
        ? 'expected schema tabane-work-results/v1'
        : `unexpected or missing data at ${formatPath(issue?.path ?? [])}`;
    throw new TabaneError('CONFIG_INVALID', `Invalid work results: ${detail}`);
  }
  const duplicate = duplicateProjectIndex(parsed.data.projects);
  if (duplicate !== -1) throw new DuplicateWorkProjectError(duplicate);
  return parsed.data;
}

/** A trace publication never includes recent task titles. */
export function attachTrace(results: WorkResults, text: string, shareTaskText = false): WorkResults {
  try {
    const trace = traceSchema.parse(JSON.parse(text));
    if (trace.tasks && !shareTaskText)
      throw new TabaneError('CONFIG_INVALID', 'Task previews require --share-task-text');
    return { ...results, projects: results.projects.map((project) => ({ ...project, recent: [] })), trace };
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    throw new TabaneError('CONFIG_INVALID', 'Invalid Stratum metrics or task previews');
  }
}
