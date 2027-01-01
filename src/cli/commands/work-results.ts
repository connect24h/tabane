import { z } from 'zod';
import { loadDashboardInput } from '../../app/dashboard-data.ts';
import { loadAppConfig } from '../../app/config.ts';
import { publishWorkResults, readWorkResultsInput } from '../../app/work-results.ts';
import { TabaneError } from '../../core/errors.ts';
import { MAX_WORK_RESULTS_BYTES, attachTrace, parseWorkResults } from '../../core/work-results.ts';
import { parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

const USAGE =
  'Usage: tabane work-results publish [--file <path>] [--trace-file <path> [--share-task-text]]\n       tabane work-results export';

export async function readStdin(stdin: CliIO['stdin']): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += bytes.byteLength;
    if (size > MAX_WORK_RESULTS_BYTES) {
      throw new TabaneError('CONFIG_INVALID', 'Invalid work results: document exceeds 4 MiB');
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

function decodeInput(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TabaneError('CONFIG_INVALID', 'Invalid work results: expected UTF-8');
  }
}

/** Publishes the summary produced by tabane-work from stdin or a file. */
export async function workResultsCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseOptions(
    args,
    { file: { type: 'string' }, 'trace-file': { type: 'string' }, 'share-task-text': { type: 'boolean' } },
    true,
  );
  if (values.help) {
    io.stdout.write(
      `${USAGE}\nRead work results JSON from stdin unless a file is supplied. Only use --share-task-text for reviewed task titles and summaries.\n`,
    );
    return 0;
  }
  if (
    positionals.length === 1 &&
    positionals[0] === 'export' &&
    values.file === undefined &&
    values['trace-file'] === undefined &&
    values['share-task-text'] === undefined
  ) {
    const config = await loadAppConfig(io.context);
    const input = await loadDashboardInput(config, io.context, {
      sync: true,
      warnWork: (message) => io.stderr.write(message + '\n'),
    });
    const snapshots = (input.workResults ?? []).map(({ env, results }) => ({
      env,
      results: { ...results, projects: results.projects.map((p) => ({ ...p, recent: [] })) },
    }));
    io.stdout.write(JSON.stringify({ local: config.env, displayName: config.displayName, snapshots }) + '\n');
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== 'publish') throw new TabaneError('CONFIG_INVALID', USAGE);
  const { file } = parseInput(
    z.object({
      file: z
        .string()
        .min(1)
        .refine((value) => !value.includes('\0'))
        .optional(),
    }),
    values,
  );
  const bytes =
    file === undefined ? await readStdin(io.stdin) : await readWorkResultsInput(file, io.context.environment.platform);
  const base = parseWorkResults(decodeInput(bytes));
  const path = parseInput(z.string().min(1).optional(), values['trace-file']);
  if (base.trace?.tasks || (values['share-task-text'] && !path))
    throw new TabaneError('CONFIG_INVALID', 'Use --trace-file with --share-task-text for task previews');
  const results =
    path === undefined
      ? base
      : attachTrace(
          base,
          decodeInput(await readWorkResultsInput(path, io.context.environment.platform)),
          values['share-task-text'] === true,
        );
  const published = await publishWorkResults(await loadAppConfig(io.context), io.context, results);
  io.stdout.write(published ? 'Work results published.\n' : 'Work results saved.\n');
  return 0;
}
