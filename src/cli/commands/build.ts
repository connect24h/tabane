import { parseSessionTrace } from '../../core/session-trace.ts';
import { readStdin } from './work-results.ts';
import { writePrivateFile } from '../../app/files.ts';
import { loadAppConfig } from '../../app/config.ts';
import { buildReport } from '../../app/report.ts';
import { PLAINTEXT_MIGRATION_WARNING } from '../../app/store.ts';
import { z } from 'zod';
import { parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

/** Builds a self-contained HTML report through an atomic, private file write. */
export async function buildCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, {
    output: { type: 'string', short: 'o', default: 'tabane-report.html' },
    'trace-stdin': { type: 'boolean' },
    json: { type: 'boolean' },
  });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane build [-o, --output <file>] [--json] [--trace-stdin]\nPipe tabane-work report --json into --trace-stdin to include local session counts.\nWrite a private HTML report (default: tabane-report.html, mode 600).\n',
    );
    return 0;
  }
  const { output } = parseInput(
    z.object({
      output: z
        .string()
        .min(1)
        .refine((s) => !s.includes('\0')),
    }),
    values,
  );
  const sessionTrace = values['trace-stdin']
    ? parseSessionTrace(new TextDecoder().decode(await readStdin(io.stdin)))
    : undefined;
  const { html, problems } = await buildReport(
    await loadAppConfig(io.context),
    io.context,
    values.json ? undefined : (problem) => io.stderr.write(`Warning: ${problem}\n`),
    sessionTrace,
  );
  await writePrivateFile(output, html);
  if (values.json) {
    io.stdout.write(`${JSON.stringify({ output, problems })}\n`);
  } else {
    io.stdout.write(`Report: ${output}\n`);
    if (problems.includes(PLAINTEXT_MIGRATION_WARNING)) io.stderr.write(`Warning: ${PLAINTEXT_MIGRATION_WARNING}\n`);
  }
  return 0;
}
