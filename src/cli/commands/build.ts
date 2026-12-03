import { writePrivateFile } from '../../app/files.ts';
import { loadAppConfig } from '../../app/config.ts';
import { buildReport } from '../../app/report.ts';
import { z } from 'zod';
import { parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

/** Builds a self-contained HTML report through an atomic, private file write. */
export async function buildCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, { output: { type: 'string', short: 'o', default: 'tabane-report.html' } });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane build [-o, --output <file>]\nWrite a private HTML report (default: tabane-report.html, mode 600).\n',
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
  await writePrivateFile(output, await buildReport(await loadAppConfig(io.context), io.context));
  io.stdout.write(`Report: ${output}\n`);
  return 0;
}
