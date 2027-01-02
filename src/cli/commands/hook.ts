import { agyStatusText, claudeStatusText, saveAgyStatus, saveClaudeStatus } from '../../app/hook.ts';
import { captureHookWorkspaces } from '../../app/herdr-workspaces.ts';
import { idSchema } from '../../core/usage.ts';
import { TabaneError } from '../../core/errors.ts';
import { parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

/** Status-line input is a few kilobytes; anything far larger is not it. */
const MAX_STDIN_BYTES = 1024 * 1024;
const INSTALL_USAGE = 'Usage: tabane hook install <claude|agy|codex|all> [--dry-run] [--force] [--command <bin>]';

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

async function installCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseOptions(
    args,
    { 'dry-run': { type: 'boolean' }, force: { type: 'boolean' }, command: { type: 'string' } },
    true,
  );
  if (values.help) {
    io.stdout.write(INSTALL_USAGE + '\n');
    return 0;
  }
  const target = positionals.length === 1 ? positionals[0] : undefined;
  if (target !== 'claude' && target !== 'agy' && target !== 'codex' && target !== 'all') {
    throw new TabaneError('CONFIG_INVALID', INSTALL_USAGE);
  }
  const bin = typeof values.command === 'string' ? values.command : 'tabane';
  if (bin.trim() === '' || bin.includes('\0'))
    throw new TabaneError('CONFIG_INVALID', 'Expected an executable name or path');
  const { installHook } = await import('../../app/hook-install.ts');
  const results = await installHook(
    { target, bin, dryRun: values['dry-run'] === true, force: values.force === true },
    io.context,
  );
  for (const result of results) io.stdout.write(result);
  return 0;
}

function statusArgs(args: readonly string[]): string[] {
  const normalized: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (arg === '--') return [...normalized, ...args.slice(index)];
    if (arg !== '--account') {
      normalized.push(arg);
      continue;
    }
    const next = args[index + 1];
    if (next === undefined || /^(?:--|--account(?:=.*)?|--print|--rich|--help|-h)$/.test(next)) {
      normalized.push('--account=');
      continue;
    }
    // Inline form lets the validator ignore invalid values that begin with a dash.
    normalized.push(`--account=${next}`);
    index++;
  }
  return normalized;
}

/** Saves status-line limits, keeping failures silent so the host program can keep rendering. */
export async function hookCommand(args: readonly string[], io: CliIO): Promise<number> {
  if (args[0] === 'install') return installCommand(args.slice(1), io);
  const { values, positionals } = parseOptions(
    statusArgs(args),
    { print: { type: 'boolean' }, rich: { type: 'boolean' }, account: { type: 'string' } },
    true,
  );
  if (values.help) {
    io.stdout.write(
      'Usage: tabane hook claude-statusline [--account <id>] [--print|--rich]\n' +
        '       tabane hook agy-statusline [--account <id>] [--print|--rich]\n' +
        'Read status or usage JSON from stdin. --print shows window percentages and --rich adds session metrics.\n' +
        INSTALL_USAGE +
        '\n',
    );
    return 0;
  }
  const target = positionals.length === 1 ? positionals[0] : undefined;
  if (target !== 'claude-statusline' && target !== 'agy-statusline')
    throw new TabaneError('CONFIG_INVALID', 'Expected hook claude-statusline or agy-statusline');
  try {
    const input = await readStdin(io);
    const provider = target === 'agy-statusline' ? 'agy' : 'claude';
    const account = idSchema.safeParse(values.account).data;
    const [saved] = await Promise.all([
      (provider === 'agy'
        ? saveAgyStatus(input, io.context, { account })
        : saveClaudeStatus(input, io.context, { account })
      ).catch(() => undefined),
      captureHookWorkspaces(io.context),
    ]);
    if (values.rich) {
      const { richStatusline } = await import('../../app/statusline.ts');
      const text = await richStatusline(input, provider, io.context);
      if (text !== '') io.stdout.write(text + '\n');
      return 0;
    }
    // Only an explicit false suppresses output. Storage errors still allow rendering from stdin.
    if (saved === false || !values.print) return 0;
    const text = provider === 'agy' ? agyStatusText(input) : claudeStatusText(input);
    if (text !== '') io.stdout.write(`${text}\n`);
  } catch {
    // A failed snapshot must never break another program's status-line command.
  }
  return 0;
}
