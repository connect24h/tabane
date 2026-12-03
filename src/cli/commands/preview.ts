import { collect } from '../../app/collect.ts';
import { loadAppConfig } from '../../app/config.ts';
import { serializeMonth } from '../../core/ledger/serialize.ts';
import { parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';
import { printCollectionWarnings } from './collect.ts';

/** Prints the canonical plaintext of each changed month without writing or publishing. */
export async function previewCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args);
  if (values.help) {
    io.stdout.write(
      'Usage: tabane preview\nPrint each changed month as canonical JSON, exactly as it would be encrypted for storage.\n',
    );
    return 0;
  }
  const result = await collect(await loadAppConfig(io.context), io.context, { write: false });
  if (result.changed.length === 0) io.stderr.write('Nothing new to store: no month would change.\n');
  for (const name of result.changed) {
    const month = result.months[name];
    if (month !== undefined) io.stdout.write(serializeMonth(month));
  }
  printCollectionWarnings(result, io);
  return 0;
}
