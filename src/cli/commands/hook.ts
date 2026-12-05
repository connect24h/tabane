import { agyStatusText, claudeStatusText, saveAgyStatus, saveClaudeStatus } from '../../app/hook.ts';
import { TabaneError } from '../../core/errors.ts';
import { parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

/** Status-line input is a few kilobytes; anything far larger is not it. */
const MAX_STDIN_BYTES = 1024 * 1024;

async function readStdin(io: CliIO): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of io.stdin) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += bytes.byteLength;
    if (size > MAX_STDIN_BYTES) return '';
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/** Saves status-line limit input, keeping all failures silent so the status line keeps working. */
export async function hookCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseOptions(args, { print: { type: 'boolean' } }, true);
  if (values.help) {
    io.stdout.write(
      'Usage: tabane hook <claude-statusline|agy-statusline> [--print]\nRead status or usage JSON from stdin; --print shows window percentages. Failures stay silent.\n',
    );
    return 0;
  }
  const target = positionals.length === 1 ? positionals[0] : undefined;
  if (target !== 'claude-statusline' && target !== 'agy-statusline')
    throw new TabaneError('CONFIG_INVALID', 'Expected hook claude-statusline or agy-statusline');
  try {
    const input = await readStdin(io);
    const saved =
      target === 'agy-statusline' ? await saveAgyStatus(input, io.context) : await saveClaudeStatus(input, io.context);
    if (!saved || !values.print) return 0;
    const text = target === 'agy-statusline' ? agyStatusText(input) : claudeStatusText(input);
    if (text !== '') io.stdout.write(`${text}\n`);
  } catch {
    // A failed snapshot must never break another program's status-line command.
  }
  return 0;
}
