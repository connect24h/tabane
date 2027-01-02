import { collect } from '../../app/collect.ts';
import type { CollectResult } from '../../app/collect.ts';
import { loadAppConfig } from '../../app/config.ts';
import { parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

/** Reports incomplete reads by source and count only, keeping paths and error details private. */
export function sourceReadWarnings(
  result: Pick<CollectResult, 'droppedEvents' | 'unreadableDatabases' | 'unreadableFiles'>,
): readonly string[] {
  const warnings = (counts: Readonly<Record<string, number>>, noun: string) =>
    Object.entries(counts).map(
      ([id, count]) => `${id}: ${count} ${noun}${count === 1 ? '' : 's'} could not be read; some usage may be missing`,
    );
  const dropped = Object.entries(result.droppedEvents).map(
    ([id, count]) => `${id}: dropped ${count} invalid usage record${count === 1 ? '' : 's'}`,
  );
  return [...dropped, ...warnings(result.unreadableDatabases, 'database'), ...warnings(result.unreadableFiles, 'file')];
}

/** Reports individual source failures as warnings without failing the collection. */
export function printCollectionWarnings(result: CollectResult, io: CliIO): void {
  for (const failure of result.failures) io.stderr.write(`Warning: ${failure.id}: ${failure.error}\n`);
  for (const warning of sourceReadWarnings(result)) {
    io.stderr.write(`Warning: ${warning}\n`);
  }
  for (const problem of result.problems) io.stderr.write(`Warning: ${problem}\n`);
}

/** Collects local usage and reports the write and publish results. */
export async function collectCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, {
    backfill: { type: 'boolean' },
    'no-publish': { type: 'boolean' },
    reencrypt: { type: 'boolean' },
    json: { type: 'boolean' },
  });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane collect [--backfill] [--no-publish] [--reencrypt] [--json]\nRead all retained logs with --backfill; skip publishing with --no-publish;\nrewrite every month for the current recipients with --reencrypt (after changing keys).\n',
    );
    return 0;
  }
  const result = await collect(await loadAppConfig(io.context), io.context, {
    backfill: values.backfill === true,
    publish: values['no-publish'] !== true,
    reencrypt: values.reencrypt === true,
  });
  if (values.json) {
    const { changed, written, published, failures, problems, droppedEvents, unreadableDatabases, unreadableFiles } =
      result;
    io.stdout.write(
      JSON.stringify({
        changed,
        written,
        published,
        failures,
        problems,
        droppedEvents,
        unreadableDatabases,
        unreadableFiles,
      }) + '\n',
    );
    return 0;
  }
  io.stdout.write(
    `Changed months: ${result.changed.join(', ') || 'none'}\nWritten: ${result.written.length}\nPublished: ${result.published ? 'yes' : 'no'}\n`,
  );
  printCollectionWarnings(result, io);
  return 0;
}
