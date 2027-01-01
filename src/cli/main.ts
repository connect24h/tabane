import { TabaneError } from '../core/errors.ts';
import { parseOptions } from './args.ts';
import { printError } from './errors.ts';
import type { CliIO, Command } from './io.ts';

declare const __TABANE_VERSION__: string;
export const BUILD_VERSION = typeof __TABANE_VERSION__ === 'undefined' ? 'dev' : __TABANE_VERSION__;

const COMMANDS: Readonly<Record<string, Command>> = {
  // Loading only the selected command keeps the status-line hook and version check lightweight.
  init: async (args, io) => (await import('./commands/init.ts')).initCommand(args, io),
  collect: async (args, io) => (await import('./commands/collect.ts')).collectCommand(args, io),
  'work-results': async (args, io) => (await import('./commands/work-results.ts')).workResultsCommand(args, io),
  preview: async (args, io) => (await import('./commands/preview.ts')).previewCommand(args, io),
  status: async (args, io) => (await import('./commands/status.ts')).statusCommand(args, io),
  watch: async (args, io) => (await import('./commands/watch.ts')).watchCommand(args, io),
  serve: async (args, io) => (await import('./commands/serve.ts')).serveCommand(args, io),
  build: async (args, io) => (await import('./commands/build.ts')).buildCommand(args, io),
  source: async (args, io) => (await import('./commands/source.ts')).sourceCommand(args, io),
  hook: async (args, io) => (await import('./commands/hook.ts')).hookCommand(args, io),
  doctor: async (args, io) => (await import('./commands/doctor.ts')).doctorCommand(args, io),
};

const HELP = `Usage: tabane <command> [options]

Bundle AI CLI usage into an encrypted ledger.

Commands:
  init         Set up this machine and its encryption keys
  collect      Collect and publish usage
  work-results export   Read encrypted environment summaries as private JSON
  work-results publish  Publish this environment's task results
  preview      Show canonical JSON that would leave this machine
  status       Show local rate-limit windows
  watch        Watch windows and send configured notifications
  serve        Serve the local dashboard
  build        Write a self-contained HTML report
  source test  Test a declarative source definition
  hook         Save, render or install status lines
  doctor       Check configuration, keys, storage and sources

Options:
  -h, --help   Show help (also: tabane <command> --help)
  --version    Show the version
`;

async function dispatch(argv: readonly string[], io: CliIO): Promise<number> {
  const name = argv[0];
  if (name === undefined || name.startsWith('-')) {
    const { values } = parseOptions(argv, { version: { type: 'boolean' } });
    io.stdout.write(values.version ? `${BUILD_VERSION}\n` : HELP);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) throw new TabaneError('CONFIG_INVALID', `Unknown command "${name}"`);
  return command(argv.slice(1), io);
}

/** Runs the CLI using injected process dependencies and returns the chosen exit code. */
export async function main(argv: readonly string[], io: CliIO): Promise<number> {
  let code: number;
  try {
    code = await dispatch(argv, io);
  } catch (error) {
    if (argv[0] === 'hook' && argv[1] === 'claude-statusline') code = 0;
    else {
      printError(error, io);
      code = 1;
    }
  }
  io.exitCode?.(code);
  return code;
}
