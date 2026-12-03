import { z } from 'zod';
import { testSource } from '../../app/source-test.ts';
import { integerOption, parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]?.map((_, index) => Math.max(...rows.map((row) => row[index]?.length ?? 0))) ?? [];
  return rows
    .map((row) =>
      row
        .map((cell, index) => cell.padEnd(widths[index] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

/** Tests a source definition and displays scan statistics and a few sample events. */
export async function sourceCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseOptions(args, { days: { type: 'string', default: '30' } }, true);
  if (values.help) {
    io.stdout.write(
      'Usage: tabane source test <definition.json> [--days <n>]\nPrint scan statistics and sample events without writing a ledger (default: 30 days).\n',
    );
    return 0;
  }
  const { days, command } = parseInput(
    z.object({
      days: integerOption(36500),
      command: z.tuple([
        z.literal('test'),
        z
          .string()
          .min(1)
          .refine((s) => !s.includes('\0')),
      ]),
    }),
    { ...values, command: positionals },
  );
  const result = await testSource(command[1], io.context, days);
  const { skipped, ...counts } = result.stats;
  const stats = [
    ...Object.entries(counts).map(([key, value]) => [key, String(value)]),
    ...Object.entries(skipped).map(([reason, count]) => [`skipped.${reason}`, String(count)]),
  ];
  const sample = result.sample.map((event) => [
    event.at.toISOString(),
    event.model,
    String(event.tokens.input),
    String(event.tokens.cachedInput),
    String(event.tokens.cacheWrite),
    String(event.tokens.output),
    event.costUsd === null ? 'unknown' : String(event.costUsd),
    String(event.count ?? 1),
  ]);
  io.stdout.write(
    `Source: ${result.id}\n${table([['Statistic', 'Count'], ...stats])}\n\n${table([['Time', 'Model', 'Input', 'Cached', 'Cache write', 'Output', 'USD', 'Events'], ...sample])}\n`,
  );
  return 0;
}
